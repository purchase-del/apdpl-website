"""Publish sanitized metadata for the latest successful Firestore sync."""

from __future__ import annotations

import datetime as dt
import json
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Iterable


PROJECT_DIR = Path(__file__).resolve().parent
REPOSITORY_DIR = PROJECT_DIR.parent
IST = dt.timezone(dt.timedelta(hours=5, minutes=30), name="IST")
TIME_ZONE = "Asia/Kolkata"
STATUS_PATHS = (
    PROJECT_DIR / "sync-status.json",
    REPOSITORY_DIR / "site" / "assets" / "sync-status.json",
    REPOSITORY_DIR / "docs" / "assets" / "sync-status.json",
)
STATUS_RELATIVE_PATHS = tuple(
    path.relative_to(REPOSITORY_DIR).as_posix() for path in STATUS_PATHS
)
PUBLISH_BRANCH = "main"
PUBLISH_WORKSPACE = Path(r"E:\APDPL_Private\Sync_Status_Publisher")
COMMIT_MESSAGE = (
    "Update last successful sync status\n\n"
    "Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
)


class SyncStatusPublishError(RuntimeError):
    """A safe-to-report failure while publishing public sync metadata."""


def _is_aware_datetime(value: Any) -> bool:
    return (
        isinstance(value, dt.datetime)
        and value.tzinfo is not None
        and value.utcoffset() is not None
    )


def select_latest_successful_record(
    records: Iterable[dict[str, Any]],
) -> dict[str, Any] | None:
    for record in records:
        if (
            isinstance(record, dict)
            and record.get("Sync_Status") == "Success"
            and _is_aware_datetime(record.get("Last_Sync_Date"))
        ):
            return record
    return None


def load_latest_successful_record(
    db: Any,
    collection_name: str = "sync_history",
) -> dict[str, Any]:
    # Keep the existing timestamp-only index and select success while scanning.
    snapshots = (
        snapshot.to_dict() or {}
        for snapshot in db.collection(collection_name)
        .order_by("Last_Sync_Date", direction="DESCENDING")
        .stream()
    )
    record = select_latest_successful_record(snapshots)
    if record is None:
        raise SyncStatusPublishError(
            "No valid successful sync_history record was found."
        )
    return record


def build_public_status(record: dict[str, Any]) -> dict[str, str]:
    if record.get("Sync_Status") != "Success":
        raise SyncStatusPublishError("Only successful sync records may be published.")
    completed_at = record.get("Last_Sync_Date")
    if not _is_aware_datetime(completed_at):
        raise SyncStatusPublishError(
            "The successful sync record has no valid completion timestamp."
        )

    return {
        "status": "Successful",
        "completed_at": completed_at.astimezone(IST).isoformat(timespec="seconds"),
        "timezone": TIME_ZONE,
    }


def write_status_files(
    status: dict[str, str],
    paths: tuple[Path, ...] = STATUS_PATHS,
) -> tuple[Path, ...]:
    if set(status) != {"status", "completed_at", "timezone"}:
        raise SyncStatusPublishError("Public sync status contains unexpected fields.")
    if status["status"] != "Successful" or status["timezone"] != TIME_ZONE:
        raise SyncStatusPublishError("Public sync status is not a valid success record.")

    serialized = json.dumps(status, sort_keys=True, separators=(",", ":")) + "\n"
    changed = tuple(
        path for path in paths
        if not path.is_file() or path.read_text(encoding="utf-8") != serialized
    )
    if not changed:
        return ()

    temporary_files: list[tuple[Path, Path]] = []
    try:
        for path in changed:
            if not path.parent.is_dir():
                raise SyncStatusPublishError(
                    "A dashboard status directory does not exist."
                )
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                newline="\n",
                prefix=f".{path.name}.",
                suffix=".tmp",
                dir=path.parent,
                delete=False,
            ) as handle:
                json.dump(status, handle, sort_keys=True, separators=(",", ":"))
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
                temporary_files.append((Path(handle.name), path))

        for temporary_path, target_path in temporary_files:
            os.replace(temporary_path, target_path)
        return changed
    except OSError as exc:
        raise SyncStatusPublishError(
            "Could not write dashboard sync status files: " + type(exc).__name__
        ) from exc
    finally:
        for temporary_path, _ in temporary_files:
            if temporary_path.exists():
                temporary_path.unlink()


def _run_git(
    args: list[str], cwd: Path = REPOSITORY_DIR
) -> subprocess.CompletedProcess[str]:
    environment = os.environ.copy()
    environment["GIT_TERMINAL_PROMPT"] = "0"
    environment["GCM_INTERACTIVE"] = "never"
    result = subprocess.run(
        ["git", "-C", str(cwd), *args],
        capture_output=True,
        check=False,
        encoding="utf-8",
        errors="replace",
        env=environment,
        text=True,
    )
    if result.returncode:
        raise SyncStatusPublishError(
            f"Git {args[0]} failed with exit code {result.returncode}."
        )
    return result


def _remote_branch_head() -> str:
    lines = _run_git(
        ["ls-remote", "origin", f"refs/heads/{PUBLISH_BRANCH}"]
    ).stdout.splitlines()
    fields = lines[0].split() if len(lines) == 1 else []
    if len(fields) != 2 or fields[1] != f"refs/heads/{PUBLISH_BRANCH}":
        raise SyncStatusPublishError("Could not verify the deployment branch on origin.")
    return fields[0]


def _ensure_publish_workspace() -> str:
    """Return the fetched origin head in the dedicated status-only worktree."""
    if not (PUBLISH_WORKSPACE / ".git").exists():
        PUBLISH_WORKSPACE.parent.mkdir(parents=True, exist_ok=True)
        _run_git([
            "worktree", "add", "--detach", str(PUBLISH_WORKSPACE),
            f"origin/{PUBLISH_BRANCH}",
        ])

    _run_git(["fetch", "origin", PUBLISH_BRANCH], cwd=PUBLISH_WORKSPACE)
    dirty = set(
        _run_git(
            ["status", "--porcelain", "--untracked-files=all"],
            cwd=PUBLISH_WORKSPACE,
        ).stdout.splitlines()
    )
    if dirty:
        raise SyncStatusPublishError(
            "The isolated publishing workspace contains pending changes; refusing to overwrite them."
        )

    # Detaching at the freshly fetched deployment head keeps retries independent
    # of any commits or index state in the user's main working tree.
    _run_git(
        ["checkout", "--detach", f"origin/{PUBLISH_BRANCH}"],
        cwd=PUBLISH_WORKSPACE,
    )
    return _remote_branch_head()


def _status_timestamp(payload: str) -> dt.datetime:
    try:
        status = json.loads(payload)
        timestamp = dt.datetime.fromisoformat(status["completed_at"])
    except (KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise SyncStatusPublishError("A sync status file has an invalid timestamp.") from exc
    if not _is_aware_datetime(timestamp):
        raise SyncStatusPublishError("A sync status timestamp has no timezone.")
    return timestamp


def commit_and_push_status_files() -> bool:
    remote_head = _ensure_publish_workspace()

    source_status = STATUS_PATHS[0].read_text(encoding="utf-8")
    source_timestamp = _status_timestamp(source_status)
    published = _run_git(
        ["show", f"origin/{PUBLISH_BRANCH}:{STATUS_RELATIVE_PATHS[0]}"],
        cwd=PUBLISH_WORKSPACE,
    ).stdout
    if _status_timestamp(published) > source_timestamp:
        raise SyncStatusPublishError(
            "The remote dashboard already contains a newer successful sync timestamp."
        )

    for source, relative in zip(STATUS_PATHS, STATUS_RELATIVE_PATHS):
        (PUBLISH_WORKSPACE / Path(relative)).write_text(
            source.read_text(encoding="utf-8"), encoding="utf-8", newline="\n"
        )
    _run_git(["add", "--", *STATUS_RELATIVE_PATHS], cwd=PUBLISH_WORKSPACE)

    staged_paths = set(
        _run_git(
            ["diff", "--cached", "--name-only"], cwd=PUBLISH_WORKSPACE
        ).stdout.splitlines()
    )
    if staged_paths - set(STATUS_RELATIVE_PATHS):
        raise SyncStatusPublishError(
            "Unexpected files were staged; refusing to commit sync status."
        )
    if staged_paths:
        _run_git(
            [
                "-c", "user.name=APDPL Sync Publisher",
                "-c", "user.email=apdpl-sync@users.noreply.github.com",
                "commit", "--only", "-m", COMMIT_MESSAGE,
                "--", *STATUS_RELATIVE_PATHS,
            ], cwd=PUBLISH_WORKSPACE
        )

    local_head = _run_git(["rev-parse", "HEAD"], cwd=PUBLISH_WORKSPACE).stdout.strip()
    if local_head != remote_head:
        committed_paths = set(
            _run_git(
                ["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"],
                cwd=PUBLISH_WORKSPACE,
            ).stdout.splitlines()
        )
        if committed_paths - set(STATUS_RELATIVE_PATHS):
            raise SyncStatusPublishError(
                "The isolated publishing commit contains a non-status path."
            )
        _run_git(
            ["push", "origin", f"HEAD:refs/heads/{PUBLISH_BRANCH}"],
            cwd=PUBLISH_WORKSPACE,
        )
        published_head = _remote_branch_head()
        if published_head != local_head:
            raise SyncStatusPublishError(
                "The remote deployment branch did not reach the status commit."
            )
        return True
    return False


def publish_latest_successful_sync(db: Any, logger: Any) -> None:
    record = load_latest_successful_record(db)
    status = build_public_status(record)
    changed = write_status_files(status)
    if changed:
        logger.info("Updated sanitized sync status in %s dashboard copies.", len(changed))

    if commit_and_push_status_files():
        logger.info("Pushed the latest successful sync status to GitHub Pages.")
    elif not changed:
        logger.info("Published sync status is already current.")
