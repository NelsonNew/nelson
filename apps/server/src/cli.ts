// CLI entry for the runBrief engine (M1). Run via the `brief` script:
//   pnpm --filter @open-coach/server exec tsx src/cli.ts [YYYY-MM-DD] [flags]
// Flags: --force (regenerate, archiving the old pair), --dry-run (assemble +
// print, no agent call → zero credit), --no-hevy (no write tools).
import { env, localDate } from "./config/env.js";
import { runBrief, type AgentUsage } from "./agent/runBrief.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseArgs(argv: string[]): {
  date: string;
  force: boolean;
  dryRun: boolean;
  hevyWrite: boolean;
} {
  let date: string | undefined;
  let force = false;
  let dryRun = false;
  let hevyWrite = true;
  for (const arg of argv) {
    if (arg === "--force") force = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--no-hevy") hevyWrite = false;
    else if (DATE_RE.test(arg)) date = arg;
    else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return { date: date ?? localDate(env.TZ), force, dryRun, hevyWrite };
}

function usageLine(u: AgentUsage): string {
  return (
    `usage: ${u.input_tokens} in / ${u.output_tokens} out tokens · ` +
    `$${u.total_cost_usd.toFixed(4)}`
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const result = await runBrief(args);

  switch (result.status) {
    case "dry-run": {
      console.log(`# dry-run ${result.date} — no agent call (zero credit)\n`);
      console.log(`snapshot (~${result.tokens} tokens):`);
      console.log(JSON.stringify(result.snapshot, null, 2));
      console.log(`\n--- system prompt (${result.systemPrompt.length} chars) ---`);
      console.log(result.systemPrompt);
      console.log("\n--- daily message ---");
      console.log(result.dailyMessage);
      break;
    }
    case "skipped":
      console.log(
        `brief for ${result.date} already exists — use --force to regenerate`,
      );
      break;
    case "failed":
      console.error(
        `✗ generation failed (invalid JSON twice) — transcript: ${result.failedPath}`,
      );
      console.error("  " + usageLine(result.usage));
      process.exitCode = 1;
      break;
    case "ok":
      console.log(
        `✓ ${result.brief.date} ${result.brief.workout.type} — ${result.brief.workout.title}`,
      );
      console.log(`  json: ${result.jsonPath}`);
      console.log(`  md:   ${result.mdPath}`);
      if (result.brief.workout.hevy_routine_id) {
        console.log(`  hevy: ${result.brief.workout.hevy_routine_id}`);
      }
      console.log(`  ${usageLine(result.usage)}`);
      break;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
