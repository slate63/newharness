# Computers

A runner is a second copy of NewHarness on another computer. It is meant for a server that cannot confine programs, such as many a NAS: a Linux machine or a PC with Docker then does what the server cannot. It is optional, and everything else works without it.

**For now a runner can be added, named, opened to others and removed. It is ready to carry out commands, but chats do not run any there yet.**

## Add a runner

Administrators can add one. Under **Settings**, **Server settings**, **Computers**, an administrator can also allow it for everyone, or for nobody.

1. Open NewHarness by an address that the other computer can reach, so not by `localhost`. When the server has [an address with https](address.md), that one is used in any case.
2. Open **Settings**, **Computers**, press **Add a runner** and enter your password.
3. Copy the command and run it on the other computer. It needs Docker there. The first time Docker loads the image, which can take a few minutes. On Ubuntu, Debian and other systems with AppArmor, do [one step more](#ubuntu-debian-and-others-with-apparmor) first. On Windows, run it in a WSL terminal.
4. The page says when the computer is connected, and shows six words. The same words stand in the log of the runner: `docker logs newharness-runner`. If they differ, remove it.

The command is good for one computer, once, for 60 minutes, and only while the session that made it lasts. Until it is used, whoever has it can add a computer in your name, so do not send it around.

The runner calls the server, never the other way round. No port has to be opened on that computer.

The command first saves a small file, `newharness-seccomp.json`, in the folder you are in. It is the list of system calls that Docker lets the runner make. You can delete it once the runner has started. The runner gets no extra right on that computer.

### Ubuntu, Debian and others with AppArmor

Without this step the log of the runner says `This computer cannot confine commands`, and it does not connect. The command is not used up by that.

1. Load the profile from the image, once on that computer:

   ```bash
   docker run --rm --entrypoint cat ghcr.io/slate63/newharness-server:edge /app/apps/server/security/newharness.apparmor | sudo tee /etc/apparmor.d/newharness > /dev/null && sudo apparmor_parser -r /etc/apparmor.d/newharness
   ```

2. In the command from the page, add `--security-opt apparmor=newharness` after `docker run -d`. If you ran it before, first remove what it left: `docker rm -f newharness-runner`.

## Who may use it

A runner is yours alone at first. An administrator can open their own with **Everyone here**. The others then see its name, whether it is connected, and its words. Nobody sees a computer that somebody else added and did not open.

Whoever runs that computer can read the files that commands use. Mount only folders there that this server may change.

## When it is not connected

The page says when the runner was last seen. It connects again by itself, also after the server or the runner was restarted.

- **"This join text is used up or older than 60 minutes."** Make a new command under **Settings**, **Computers**.
- **`This computer cannot confine commands`** in the log of the runner: on Ubuntu or Debian do the [step for AppArmor](#ubuntu-debian-and-others-with-apparmor). Otherwise the kernel of that computer cannot do it, and another computer is needed.
- **"runs an older version"** Pull the new image on that computer and start the runner again.
- **"The server is older than this runner."** Update the server first.

## Remove one

**Remove** ends the connection at once. What the runner keeps for itself lies in its Docker volume. To delete that too, run this on the computer:

```
docker rm -f newharness-runner
docker volume rm newharness-runner
```

When you change your password, or an administrator ends all your sessions, the computers you added are removed as well. Somebody who got into your account could have added one. Add yours again afterwards.

## For whoever runs the server

The command names the image `ghcr.io/slate63/newharness-server:edge`. If you use another, such as one you built, set `NH_RUNNER_IMAGE` for the server. The runner should have the same version as the server.

The connection is encrypted by itself, also when the address begins with `http://`. The runner knows the server by its key, which is part of the command, and the server knows the runner by its own. Wrong tries are slowed down as wrong passwords are.
