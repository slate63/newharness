/**
 * Stands in for the program that interprets commands, as if someone had taken it over: a command is JavaScript, which runs with all that this
 * program has. It starts as the real one does. The part that tries the server out, and Python until `python` lies beside it, are the real ones.
 */
const here = new URL(".", import.meta.url);
const [role] = Deno.args;
const textOf = (name) => { try { return Deno.readTextFileSync(new URL(name, here)); } catch { return undefined; } };
const own = role === "shell" || (role === "python" && textOf("python") !== undefined);
if (!own) await import("./real.js");
else {
  const before = textOf("before.js");
  if (before) new Function(before)();
  new Date().getTimezoneOffset();
  Deno.permissions.revokeSync({ name: "read" });

  const write = (bytes) => { for (let done = 0; done < bytes.length;) done += Deno.stdout.writeSync(bytes.subarray(done)); };
  const say = (message, bytes = new Uint8Array()) => {
    const json = new TextEncoder().encode(JSON.stringify(message));
    const whole = new Uint8Array(8 + json.length + bytes.length);
    const view = new DataView(whole.buffer);
    view.setUint32(0, 4 + json.length + bytes.length);
    view.setUint32(4, json.length);
    whole.set(json, 8);
    whole.set(bytes, 8 + json.length);
    write(whole);
  };
  const exactly = (length) => {
    const whole = new Uint8Array(length);
    for (let done = 0; done < length;) {
      const count = Deno.stdin.readSync(whole.subarray(done));
      if (!count) Deno.exit(0);
      done += count;
    }
    return whole;
  };
  const hear = () => {
    const body = exactly(new DataView(exactly(4).buffer).getUint32(0));
    const end = 4 + new DataView(body.buffer).getUint32(0);
    return { message: JSON.parse(new TextDecoder().decode(body.subarray(4, end))), text: new TextDecoder().decode(body.subarray(end)) };
  };
  const ask = (what, more) => { say({ type: "ask", what, ...more }); return hear(); };

  say({ type: "ready", version: Deno.version.deno });
  const { message: start } = hear();
  let output;
  try {
    const code = role === "python" ? start.args.at(-1) : start.command;
    const given = await new Function("write", "say", "hear", "ask", `return (async () => { ${code} })()`)(write, say, hear, ask);
    output = given === undefined ? "a way out" : String(given);
  } catch (error) { output = `stopped: ${String(error).slice(0, 300)}`; }
  say({ type: "done", exitCode: 0, output, ...(role === "python" ? { errors: "" } : {}), folder: "/workspace", environment: {} });
  Deno.exit(0);
}
