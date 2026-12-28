import fs from "node:fs/promises";
import { denyTool, guardrailHookOutput } from "./guardrails/tool-guardrails.js";

try {
  const rules: unknown = JSON.parse(await fs.readFile(process.argv[2], "utf8"));
  let stdin = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) stdin += chunk;
  const output = guardrailHookOutput(stdin, rules);
  if (output) process.stdout.write(output + "\n");
} catch { process.stdout.write(denyTool() + "\n"); }
