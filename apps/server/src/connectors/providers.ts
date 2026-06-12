// Provider registry + resolution. athlete.json picks a provider per
// capability (default: hevy for strength, polar for endurance + recovery);
// credentials come from env. Adding Garmin/Apple Health later = one new file
// implementing the interfaces + one registry entry — snapshot.ts stays
// untouched.
//
// Missing credentials do NOT crash resolution: the capability resolves to a
// stub whose calls throw ConnectorError, which buildSnapshot turns into
// nulls/empty arrays + a data_gaps note (spec 02 §8). An unknown provider
// NAME, by contrast, is a config typo and throws immediately.
import { HevyStrengthSource } from "./hevy.js";
import { PolarRecoverySource } from "./polar.js";
import {
  ConnectorError,
  type EnduranceSource,
  type RecoverySource,
  type Sources,
  type StrengthSource,
} from "./sources.js";
import type { AthleteConfig } from "./athleteConfig.js";

export type ProviderEnv = Partial<
  Record<"HEVY_API_KEY" | "POLAR_ACCESS_TOKEN" | "TZ", string>
>;

type Registry = {
  strength: Record<string, (env: ProviderEnv) => StrengthSource>;
  endurance: Record<string, (env: ProviderEnv) => EnduranceSource>;
  recovery: Record<string, (env: ProviderEnv) => RecoverySource>;
};

function missing(provider: string, envKey: string): ConnectorError {
  return new ConnectorError(`${envKey} not set — ${provider} unavailable`, {
    provider,
  });
}

function unavailableStrength(provider: string, envKey: string): StrengthSource {
  return {
    strengthWorkouts: async () => {
      throw missing(provider, envKey);
    },
  };
}

function unavailableEndurance(provider: string, envKey: string): EnduranceSource {
  return {
    enduranceSessions: async () => {
      throw missing(provider, envKey);
    },
  };
}

function unavailableRecovery(provider: string, envKey: string): RecoverySource {
  const reject = async () => {
    throw missing(provider, envKey);
  };
  return {
    sleepNights: reject,
    recharges: reject,
    dailyLoad: reject,
    dailyActivity: reject,
  };
}

function polarSource(env: ProviderEnv): PolarRecoverySource | null {
  return env.POLAR_ACCESS_TOKEN
    ? new PolarRecoverySource({ accessToken: env.POLAR_ACCESS_TOKEN })
    : null;
}

const REGISTRY: Registry = {
  strength: {
    hevy: (env) =>
      env.HEVY_API_KEY
        ? new HevyStrengthSource({
            apiKey: env.HEVY_API_KEY,
            timeZone: env.TZ ?? "Europe/Berlin",
          })
        : unavailableStrength("hevy", "HEVY_API_KEY"),
  },
  endurance: {
    polar: (env) =>
      polarSource(env) ?? unavailableEndurance("polar", "POLAR_ACCESS_TOKEN"),
  },
  recovery: {
    polar: (env) =>
      polarSource(env) ?? unavailableRecovery("polar", "POLAR_ACCESS_TOKEN"),
  },
};

const DEFAULTS = { strength: "hevy", endurance: "polar", recovery: "polar" };

function pick<T>(
  capability: keyof Registry,
  registry: Record<string, (env: ProviderEnv) => T>,
  name: string,
  env: ProviderEnv,
): T {
  const factory = registry[name];
  if (!factory) {
    throw new Error(
      `unknown ${capability} provider "${name}" in athlete.json — ` +
        `known: ${Object.keys(registry).join(", ")}`,
    );
  }
  return factory(env);
}

export function resolveSources(
  config: AthleteConfig,
  env: ProviderEnv = process.env as ProviderEnv,
): Sources {
  const chosen = config.providers;
  return {
    strength: pick(
      "strength",
      REGISTRY.strength,
      chosen?.strength ?? DEFAULTS.strength,
      env,
    ),
    endurance: pick(
      "endurance",
      REGISTRY.endurance,
      chosen?.endurance ?? DEFAULTS.endurance,
      env,
    ),
    recovery: pick(
      "recovery",
      REGISTRY.recovery,
      chosen?.recovery ?? DEFAULTS.recovery,
      env,
    ),
  };
}
