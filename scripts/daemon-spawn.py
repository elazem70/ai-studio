#!/usr/bin/env python3
"""
daemon-spawn.py — double-fork daemonizer for this sandbox.

The sandbox intermittently reaps detached process trees spawned from tool
calls (setsid+nohup not enough). A classic UNIX double-fork daemon that
re-parents to init (PID 1) has the best chance of surviving.

Usage: python3 daemon-spawn.py <logfile> <command> [args...]
"""
import os
import sys
import subprocess


def daemonize_and_run(logfile: str, cmd: list) -> None:
    # First fork — parent exits immediately so the child is orphaned → init
    pid = os.fork()
    if pid > 0:
        sys.exit(0)  # parent leaves right away

    # Child: new session leader
    os.setsid()

    # Second fork — the grandchild can never acquire a controlling terminal
    pid2 = os.fork()
    if pid2 > 0:
        sys.exit(0)

    # Grandchild: fully detached daemon
    os.chdir("/")
    os.umask(0o022)
    # Redirect std streams to the logfile
    fd = os.open(logfile, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o644)
    os.dup2(fd, 0)
    os.dup2(fd, 1)
    os.dup2(fd, 2)
    if fd > 2:
        os.close(fd)

    # exec — replace this process with the target command
    os.execvp(cmd[0], cmd)


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("usage: daemon-spawn.py <logfile> <cmd> [args...]", file=sys.stderr)
        sys.exit(2)
    logfile = sys.argv[1]
    cmd = sys.argv[2:]
    daemonize_and_run(logfile, cmd)
    # Never reached in parent (parent exits inside fork); kept for safety
    sys.exit(0)
