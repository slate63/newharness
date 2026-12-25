"""Joins ports inside the command sandbox with the server, for a command that was given a door.

    door.py <socket> [<port> ...]

It runs inside the sandbox and only ever calls: the server never opens anything here. Each call to the socket begins with one of these.

    CONNECT idle:0 HTTP/1.1          It waits. When the server wants a port of this sandbox it answers "HTTP/1.1 200 <port>".
                                     This program connects to that port on 127.0.0.1 or ::1, says "ok" or "no" on a line, and joins the two.
    CONNECT port:<port> HTTP/1.1     Somebody in here called one of the ports given above, which belong to another command of the same
                                     conversation. The server answers 200 and joins the two, or refuses.

It returns once it listens, and goes on in the background until the sandbox ends. The server trusts nothing it says and has limits of its own.
"""

import asyncio
import os
import socket
import sys

IDLE = 4
# Idle ones among them, so that the server's own limit is never what stops this program.
MOST = 68
PIECE = 65536
AGAIN_AFTER = 1.0


def listen(port):
    """None when something has the port already."""
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        listener.bind(("127.0.0.1", port))
        listener.listen(64)
        return listener
    except OSError:
        listener.close()
        return None


async def call(path, what):
    """A call to the server, and the first line of its answer once that is there."""
    reader, writer = await asyncio.open_unix_connection(path)
    try:
        writer.write(f"CONNECT {what} HTTP/1.1\r\nHost: door\r\n\r\n".encode())
        head = await reader.readuntil(b"\r\n\r\n")
        return reader, writer, head.split(b"\r\n")[0].split()
    except BaseException:
        writer.close()
        raise


async def carry(reader, writer):
    while piece := await reader.read(PIECE):
        writer.write(piece)
        await writer.drain()
    if writer.can_write_eof():
        writer.write_eof()


async def join(reader, writer, other_reader, other_writer):
    try:
        async with asyncio.TaskGroup() as both:
            both.create_task(carry(reader, other_writer))
            both.create_task(carry(other_reader, writer))
    except* OSError:
        pass
    finally:
        writer.close()
        other_writer.close()


async def reach(port, reader, writer):
    """What the server asked for: a port in here."""
    for host in ("127.0.0.1", "::1"):
        try:
            inner = await asyncio.open_connection(host, port)
        except OSError:
            continue
        writer.write(b"ok\n")
        await join(reader, writer, *inner)
        return
    writer.write(b"no\n")
    writer.close()


async def main(path, listeners):
    room = asyncio.Semaphore(MOST)
    # Without this list a task that nobody waits for can be collected while it runs.
    running = set()

    async def wait():
        while True:
            await room.acquire()
            try:
                reader, writer, answer = await call(path, "idle:0")
                port = int(answer[2])
            except (OSError, EOFError, ValueError, IndexError, asyncio.LimitOverrunError):
                room.release()
                await asyncio.sleep(AGAIN_AFTER)
                continue
            task = asyncio.create_task(reach(port, reader, writer))
            running.add(task)
            task.add_done_callback(lambda done: (running.discard(done), room.release()))

    def called(port):
        async def answer(reader, writer):
            async with room:
                try:
                    outer_reader, outer_writer, answer = await call(path, f"port:{port}")
                except (OSError, EOFError, asyncio.LimitOverrunError):
                    writer.close()
                    return
                if answer[1:2] != [b"200"]:
                    writer.close()
                    outer_writer.close()
                    return
                await join(reader, writer, outer_reader, outer_writer)
        return answer

    for port, listener in listeners:
        await asyncio.start_server(called(port), sock=listener)
    await asyncio.gather(*(wait() for _ in range(IDLE)))


if __name__ == "__main__":
    ports = [(port, listen(port)) for port in map(int, sys.argv[2:])]
    # The command starts when this returns, and then every port is there.
    if os.fork():
        os._exit(0)
    os.setsid()
    nothing = os.open("/dev/null", os.O_RDWR)
    for descriptor in (0, 1, 2):
        os.dup2(nothing, descriptor)
    asyncio.run(main(sys.argv[1], [(port, listener) for port, listener in ports if listener]))
