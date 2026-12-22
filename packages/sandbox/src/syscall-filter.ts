/** Syscalls a sandboxed command may never make, by processor: [x64, arm64]. */
const refused: Record<string, [number, number]> = {
  unshare: [272, 97], setns: [308, 268], mount: [165, 40], umount2: [166, 39], pivot_root: [155, 41], chroot: [161, 51],
  open_tree: [428, 428], move_mount: [429, 429], fsopen: [430, 430], fsconfig: [431, 431], fsmount: [432, 432], fspick: [433, 433],
  mount_setattr: [442, 442], open_by_handle_at: [304, 265], ptrace: [101, 117], process_vm_readv: [310, 270], process_vm_writev: [311, 271],
  bpf: [321, 280], perf_event_open: [298, 241], userfaultfd: [323, 282], io_uring_setup: [425, 425], io_uring_enter: [426, 426],
  io_uring_register: [427, 427], add_key: [248, 217], request_key: [249, 218], keyctl: [250, 219], init_module: [175, 105],
  finit_module: [313, 273], kexec_load: [246, 104],
};
const clone: [number, number] = [56, 220];
const clone3: [number, number] = [435, 435];
const socket: [number, number] = [41, 198];
const auditArchitecture: [number, number] = [0xc000003e, 0xc00000b7];
const namespaceFlags = 0x7e020000;
/** Unix, IPv4, IPv6 and netlink; notably not vsock, which network namespaces do not isolate. */
const socketFamilies = [1, 2, 10, 16];

const allow = 0x7fff0000;
const fail = (errno: number) => 0x00050000 | errno;
const kill = 0x80000000;
const EPERM = 1;
const ENOSYS = 38;
const EAFNOSUPPORT = 97;

type Instruction = [code: number, jumpTrue: number, jumpFalse: number, value: number];
const load = (offset: number): Instruction => [0x20, 0, 0, offset];
const returns = (value: number): Instruction => [0x06, 0, 0, value];
const skipUnlessEqual = (value: number, count: number): Instruction => [0x15, 0, count, value];

/** The filter as the classic BPF program bubblewrap's `--seccomp` expects. */
export function syscallFilter(architecture: string = process.arch): Buffer {
  const cpu = architecture === "x64" ? 0 : 1;
  if (architecture !== "x64" && architecture !== "arm64") throw new Error(`No syscall filter for ${architecture}`);
  const program: Instruction[] = [
    load(4), skipUnlessEqual(auditArchitecture[cpu], 1), [0x05, 0, 0, 1], returns(kill),
    load(0),
  ];
  if (cpu === 0) program.push([0x35, 0, 1, 0x40000000], returns(kill)); // the x32 numbering would bypass the list
  for (const numbers of Object.values(refused)) program.push(skipUnlessEqual(numbers[cpu], 1), returns(fail(EPERM)));
  // The C library falls back to clone, whose flags a filter can read.
  program.push(skipUnlessEqual(clone3[cpu], 1), returns(fail(ENOSYS)));
  program.push(skipUnlessEqual(clone[cpu], 4), load(16), [0x45, 0, 1, namespaceFlags], returns(fail(EPERM)), returns(allow));
  program.push(skipUnlessEqual(socket[cpu], 2 + socketFamilies.length * 2), load(16));
  for (const family of socketFamilies) program.push(skipUnlessEqual(family, 1), returns(allow));
  program.push(returns(fail(EAFNOSUPPORT)), returns(allow));
  const bytes = Buffer.alloc(program.length * 8);
  program.forEach(([code, jumpTrue, jumpFalse, value], index) => {
    bytes.writeUInt16LE(code, index * 8);
    bytes.writeUInt8(jumpTrue, index * 8 + 2);
    bytes.writeUInt8(jumpFalse, index * 8 + 3);
    bytes.writeUInt32LE(value >>> 0, index * 8 + 4);
  });
  return bytes;
}
