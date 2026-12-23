// Loaded into a program that a test starts. Its input closes when the test's process ends, in whatever way, and then the program ends too.
process.stdin.on("end", () => process.exit()).on("error", () => process.exit()).resume();
