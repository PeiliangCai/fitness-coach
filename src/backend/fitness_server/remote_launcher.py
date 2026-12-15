import asyncio
import errno
import fcntl
import hashlib
import logging
import os
import re
import signal
import socket
import sys
import time
from contextlib import ExitStack, asynccontextmanager, suppress
from dataclasses import dataclass
from pathlib import Path

import uvicorn

from .accounts.sms import aliyun_sms_credentials
from .app import create_app
from .settings import Settings

HOST = "127.0.0.1"
SHUTDOWN_TIMEOUT = 15
PROC = Path("/proc")
# SHA-256 of the exact Python -c argument in the previous run-remote.sh.
LEGACY_INLINE_CODE_SHA256 = "ae6a77ea14acd196b941e24767da81b7ca6c2c901f3d848e9d6ef86cc260187f"


class LaunchError(Exception):
    pass


@dataclass(frozen=True)
class PreviousService:
    process: Path
    pidfd: int
    start_tick: int
    socket_inode: int


def command_line(process):
    return (process / "cmdline").read_bytes().rstrip(b"\0").split(b"\0")


def launcher_parent(parent_pid, launcher_args):
    parent = PROC / str(parent_pid)
    args = command_line(parent)
    tail_size = 3 + len(launcher_args)
    if len(args) < 6 + tail_size or args[1:4] != [b"--quiet", b"run", b"--locked"]:
        return False
    bash, script, flag, *extra = args[-tail_size:]
    if bash != b"bash" or flag != b"--from-uv" or extra != launcher_args:
        return False
    dotenv = args[4:-tail_size]
    if dotenv[:2] == [b"--env-file", b".env"]:
        dotenv = dotenv[2:]
    if dotenv[-2:] == [b"--env-file", b".env.remote"]:
        dotenv = dotenv[:-2]
    return (len(dotenv) == 2 and dotenv[0] == b"--env-file" and dotenv[1].startswith(b"/proc/self/fd/")
            and dotenv[1].removeprefix(b"/proc/self/fd/").isdigit()
            and parent.stat().st_uid == os.geteuid() and (parent / "cwd").samefile(".")
            and (parent / "exe").readlink().name.removesuffix(" (deleted)") == "uv"
            and Path(os.fsdecode(script)).samefile("run-remote.sh"))


def launcher_command(process, parent_pid, same_interpreter):
    args = command_line(process)[1:]
    if len(args) == 4 and args[:2] == [b"-m", b"fitness_server.remote_launcher"]:
        return all(value.isdigit() for value in args[2:]) and (same_interpreter or launcher_parent(parent_pid, args[2:]))
    if len(args) == 2 and args[0] == b"-c":
        if hashlib.sha256(args[1]).hexdigest() == LEGACY_INLINE_CODE_SHA256:
            return same_interpreter or launcher_parent(parent_pid, [])
    # The earliest launcher shared its module command with standalone deployments.
    return args == [b"-m", b"fitness_server"] and launcher_parent(parent_pid, [])


def listener_inode(port):
    # Linux procfs displays IPv4 addresses in native byte order and TCP LISTEN as 0A.
    address = int.from_bytes(socket.inet_aton(HOST), sys.byteorder)
    endpoint = f"{address:08X}:{port:04X}"
    wildcard = f"00000000:{port:04X}"
    matches = []
    with (PROC / "net/tcp").open() as table:
        next(table)
        for line in table:
            fields = line.split()
            if fields[3] == "0A" and fields[1] in {endpoint, wildcard}:
                matches.append(fields)
    if len(matches) == 1 and matches[0][1] == endpoint and int(matches[0][7]) == os.geteuid():
        return int(matches[0][9])
    return None


def verified_start_tick(process, port, inode):
    try:
        if process.stat().st_uid != os.geteuid() or not (process / "cwd").samefile("."):
            return None
        executable = process / "exe"
        same_interpreter = executable.samefile(PROC / "self/exe")
        if not same_interpreter:
            name = executable.readlink().name.removesuffix(" (deleted)")
            if not re.fullmatch(r"(?:python|pypy)(?:[0-9]+(?:\.[0-9]+)*t?)?", name):
                return None
        target = f"socket:[{inode}]"
        for fd in (process / "fd").iterdir():
            with suppress(FileNotFoundError):
                if os.readlink(fd) == target:
                    break
        else:
            return None

        fields = (process / "stat").read_bytes().rsplit(b") ", 1)[1].split()
        if not launcher_command(process, int(fields[1]), same_interpreter):
            return None
        environment = dict(item.split(b"=", 1) for item in (process / "environ").read_bytes().split(b"\0") if b"=" in item)
        if (environment.get(b"FITNESS_REMOTE_DEFAULTS_READY") == b"1"
                and environment.get(b"FITNESS_MODE") == b"production"
                and environment.get(b"FITNESS_HOST") == HOST.encode()
                and environment.get(b"FITNESS_DB_PATH")
                and int(os.fsdecode(environment.get(b"FITNESS_PORT", b""))) == port):
            return int(fields[19])
    except (OSError, ValueError):
        # A process can exit or close a descriptor at any point during discovery.
        pass
    return None


def previous_service(port, request_tick, cleanup):
    inode = listener_inode(port)
    if not inode:
        return None
    if not hasattr(os, "pidfd_open") or not hasattr(signal, "pidfd_send_signal"):
        raise LaunchError("当前 WSL 内核或 Python 无法安全替换已有进程。")
    found = None
    for process in PROC.iterdir():
        if not process.name.isdecimal():
            continue
        start_tick = verified_start_tick(process, port, inode)
        if start_tick is None:
            continue
        try:
            pidfd = os.pidfd_open(int(process.name))
        except ProcessLookupError:
            continue
        cleanup.callback(os.close, pidfd)
        # Recheck after obtaining the pidfd. Signals target that handle only.
        if verified_start_tick(process, port, inode) != start_tick:
            continue
        if found is not None:
            return None
        found = PreviousService(process, pidfd, start_tick, inode)
    if found is not None and found.start_tick >= request_tick:
        raise LaunchError("本次请求期间已有日常后端启动，请稍后重试。")
    return found


def port_occupied(port):
    return LaunchError(f"{HOST}:{port} 已被占用，无法确认监听进程是此项目的日常后端。")


def bind_listener(listener, port):
    try:
        listener.bind((HOST, port))
    except OSError as error:
        if error.errno == errno.EADDRINUSE:
            return False
        raise LaunchError(f"无法监听 {HOST}:{port}（{error.strerror}）。") from None
    return True


async def replace_listener(listener, port, previous):
    bound = bind_listener(listener, port)
    if not bound:
        if (listener_inode(port) == previous.socket_inode
                and verified_start_tick(previous.process, port, previous.socket_inode) == previous.start_tick):
            print(f"发现已有日常后端（PID {previous.process.name}），正在正常关闭。", flush=True)
            with suppress(ProcessLookupError):
                signal.pidfd_send_signal(previous.pidfd, signal.SIGTERM)
        else:
            bound = bind_listener(listener, port)
            if not bound:
                raise port_occupied(port)

    loop = asyncio.get_running_loop()
    exited = asyncio.Event()
    loop.add_reader(previous.pidfd, exited.set)
    timed_out = False
    try:
        await asyncio.wait_for(exited.wait(), SHUTDOWN_TIMEOUT)
    except asyncio.TimeoutError:
        timed_out = True
    finally:
        loop.remove_reader(previous.pidfd)
    if not bound and not bind_listener(listener, port):
        if timed_out:
            raise LaunchError(f"等待旧日常后端退出超时，{HOST}:{port} 仍被占用。")
        raise port_occupied(port)
    if timed_out:
        print(f"旧日常后端已释放 {HOST}:{port}，仍在退出。", flush=True)


def check_request(lock_fd, request_tick):
    os.set_inheritable(lock_fd, False)
    fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    boot_id = (PROC / "sys/kernel/random/boot_id").read_bytes().strip()
    ready = os.pread(lock_fd, 80, 0).split()
    if len(ready) == 2 and ready[0] == boot_id and ready[1].isdigit() and int(ready[1]) >= request_tick:
        raise LaunchError("本次请求期间已有日常后端启动，请稍后重试。")
    return boot_id


def release_startup_lock(lock_fd, boot_id):
    # The marker also covers launch requests delayed before their first flock call.
    ready_tick = time.clock_gettime_ns(time.CLOCK_BOOTTIME) * os.sysconf("SC_CLK_TCK") // 1_000_000_000
    marker = boot_id + b" " + str(ready_tick).encode() + b"\n"
    os.pwrite(lock_fd, marker, 0)
    os.ftruncate(lock_fd, len(marker))
    fcntl.flock(lock_fd, fcntl.LOCK_UN)
    os.close(lock_fd)


def run(lock_fd, request_tick):
    boot_id = check_request(lock_fd, request_tick)
    settings = Settings.from_environment()
    if aliyun_sms_credentials() and not settings.allowed_phones and os.getenv("FITNESS_ALLOWED_PHONES") != "":
        raise LaunchError("请在 .env.remote 中配置 FITNESS_ALLOWED_PHONES。留空开放注册与登录，填写号码限定使用范围。")
    try:
        port = int(os.environ["FITNESS_PORT"])
    except (KeyError, ValueError):
        port = -1
    if not 0 <= port <= 65535:
        raise LaunchError("FITNESS_PORT 须为 0 至 65535 的 TCP 端口号。")

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener, ExitStack() as cleanup:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        previous = None
        if not bind_listener(listener, port):
            previous = previous_service(port, request_tick, cleanup)
            if previous is None and not bind_listener(listener, port):
                raise port_occupied(port)

        app = create_app(settings)
        config = uvicorn.Config(app, host=HOST, port=port, proxy_headers=False, lifespan="on")
        if config.workers > 1:
            raise LaunchError("日常启动入口须使用一个 Uvicorn 服务进程。")
        server = uvicorn.Server(config)
        app_lifespan = app.router.lifespan_context

        @asynccontextmanager
        async def lifespan(application):
            # Initialize app state before stopping the previous server, using the normal lifespan once.
            async with app_lifespan(application) as state:
                if server.should_exit:
                    raise LaunchError("已取消启动。")
                if previous is not None:
                    await replace_listener(listener, port, previous)
                    cleanup.close()
                if server.should_exit:
                    raise LaunchError("已取消启动。")
                listener.listen(config.backlog)
                release_startup_lock(lock_fd, boot_id)
                logging.getLogger("uvicorn.error").info(
                    "Uvicorn running on http://%s:%d (Press CTRL+C to quit)", HOST, listener.getsockname()[1],
                )
                yield state

        app.router.lifespan_context = lifespan
        with suppress(KeyboardInterrupt):
            server.run(sockets=[listener])
        if not server.started:
            raise LaunchError("Uvicorn 未完成启动。")


if __name__ == "__main__":
    try:
        if len(sys.argv) != 3 or not all(arg.isascii() and arg.isdecimal() for arg in sys.argv[1:]):
            raise LaunchError("请直接运行 run-remote.sh。")
        run(int(sys.argv[1]), int(sys.argv[2]))
    except (LaunchError, ValueError) as error:
        print(f"远程后端启动失败：{error}", file=sys.stderr)
        sys.exit(2)
