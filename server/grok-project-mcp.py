"""Update a project-local config using directory-relative, no-follow operations."""
import json
import os
import re
import stat
import sys
import uuid
from contextlib import ExitStack


def configure(root, block):
    root = os.path.abspath(root)
    original = os.lstat(root)
    if not stat.S_ISDIR(original.st_mode):
        raise ValueError("The project root must be a real directory.")
    canonical = os.path.realpath(root)
    if canonical == os.path.realpath(os.path.expanduser("~")):
        return False

    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    with ExitStack() as cleanup:
        root_fd = os.open(canonical, directory_flags)
        cleanup.callback(os.close, root_fd)
        if not os.path.samestat(original, os.fstat(root_fd)):
            raise ValueError("The project directory changed during MCP setup.")
        try:
            os.mkdir(".grok", mode=0o700, dir_fd=root_fd)
        except FileExistsError:
            pass
        grok_fd = os.open(".grok", directory_flags, dir_fd=root_fd)
        cleanup.callback(os.close, grok_fd)

        name = "config.toml"
        try:
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=grok_fd)
        except FileNotFoundError:
            current = ""
            before = None
        else:
            with os.fdopen(fd, "r", encoding="utf-8") as source:
                before = os.fstat(source.fileno())
                if not stat.S_ISREG(before.st_mode):
                    raise ValueError("The project MCP config must be a regular file.")
                current = source.read()

        section = r"(?ms)^\[mcp_servers\.super_terminal\][^\n]*(?:\n.*?(?=^\[|\Z)|\Z)"
        if re.search(section, current):
            content = re.sub(section, lambda _: block.rstrip() + "\n\n", current, count=1)
        else:
            content = (current.rstrip() + "\n\n" if current.strip() else "") + block

        pending = ".config-" + uuid.uuid4().hex
        fd = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=grok_fd)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as target:
                target.write(content.rstrip() + "\n")
            if not os.path.samestat(os.lstat(canonical), original) or not os.path.samestat(
                os.stat(".grok", dir_fd=root_fd, follow_symlinks=False), os.fstat(grok_fd)
            ):
                raise ValueError("The project directory changed during MCP setup.")
            try:
                after = os.stat(name, dir_fd=grok_fd, follow_symlinks=False)
            except FileNotFoundError:
                after = None
            if (before is None) != (after is None) or (before and not os.path.samestat(before, after)):
                raise ValueError("The project MCP config changed during setup.")
            os.replace(pending, name, src_dir_fd=grok_fd, dst_dir_fd=grok_fd)
        finally:
            try:
                os.unlink(pending, dir_fd=grok_fd)
            except FileNotFoundError:
                pass
    return True


if __name__ == "__main__":
    try:
        block = json.load(sys.stdin)
        print("written" if configure(sys.argv[1], block) else "skipped")
    except (OSError, ValueError):
        sys.exit("Project MCP config must be inside a real project directory and must not use symlinks.")
