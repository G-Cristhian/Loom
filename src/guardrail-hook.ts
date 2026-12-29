export {};

try {
  const { default: fs } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const { guardrailHookOutput } = await import("./guardrails/tool-guardrails.js");
  const bytes = await fs.readFile(process.argv[2]);
  if (createHash("sha256").update(bytes).digest("hex") !== process.argv[3]) throw new Error();
  const rules: unknown = JSON.parse(bytes.toString("utf8"));
  let stdin = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) stdin += chunk;
  const output = guardrailHookOutput(stdin, rules);
  if (output) process.stdout.write(output + "\n");
} catch {
  process.stderr.write("Guardrail check failed\n");
  process.exitCode = 2;
}
