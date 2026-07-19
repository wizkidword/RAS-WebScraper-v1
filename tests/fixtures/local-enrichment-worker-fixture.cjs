const readline = require("node:readline");

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

emit({ type: "ready" });

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  const request = JSON.parse(line);
  if (request.type === "shutdown") {
    input.close();
    return;
  }
  if (request.input === "crash") {
    process.exit(7);
    return;
  }
  const reply = () =>
    emit({
      id: request.id,
      ok: true,
      text: `${request.mode}:${request.input}`,
      tool: "fixture-worker",
      tool_version: "1.0.0",
      model: "fixture-model"
    });
  if (request.input === "slow") {
    setTimeout(reply, 250);
    return;
  }
  reply();
});
