import { z } from 'zod';

/**
 * When the ads between levels (interstitials) come, set by the owner from GET/POST /admin/ads (adsAdmin.ts) into
 * smash_festival_config/ads_ios and /ads_android, to try one way after another and keep the best. A scenario fills
 * every field at once; any field sent with it is taken over it. Games older than 1.10 only read interFromLevel,
 * interFrequency and interOnEveryTry.
 */
export const SCENARIOS = {
  standart: { label: 'Standart: kazanınca, kaybedince ve çıkarken; en az 2 dakika arayla', interOnWin: true, interOnLose: true, interOnQuit: true, interEvery: 1, interFrequency: 120, interGraceSeconds: 0 },
  kazaninca: { label: 'Yalnız bölüm kazanınca; en az 2 dakika arayla', interOnWin: true, interOnLose: false, interOnQuit: false, interEvery: 1, interFrequency: 120, interGraceSeconds: 0 },
  her_2_bolum: { label: 'Her 2 kazanılan bölümde bir', interOnWin: true, interOnLose: false, interOnQuit: false, interEvery: 2, interFrequency: 0, interGraceSeconds: 0 },
  her_3_bolum: { label: 'Her 3 kazanılan bölümde bir', interOnWin: true, interOnLose: false, interOnQuit: false, interEvery: 3, interFrequency: 0, interGraceSeconds: 0 },
  kaybedince: { label: 'Yalnız kaybedince ve bölümden çıkarken', interOnWin: false, interOnLose: true, interOnQuit: true, interEvery: 1, interFrequency: 60, interGraceSeconds: 0 },
  cikarken: { label: 'Yalnız bölümden yarıda çıkarken', interOnWin: false, interOnLose: false, interOnQuit: true, interEvery: 1, interFrequency: 60, interGraceSeconds: 0 },
  sik: { label: 'Sık: her fırsatta, en az 1 dakika arayla', interOnWin: true, interOnLose: true, interOnQuit: true, interEvery: 1, interFrequency: 60, interGraceSeconds: 0 },
  seyrek: { label: 'Seyrek: her fırsatta, en az 3 dakika arayla, açılıştan sonraki ilk 3 dakika hiç', interOnWin: true, interOnLose: true, interOnQuit: true, interEvery: 1, interFrequency: 180, interGraceSeconds: 180 },
  kapali: { label: 'Kapalı: bölüm arası reklam yok', interOnWin: false, interOnLose: false, interOnQuit: false, interEvery: 1, interFrequency: 120, interGraceSeconds: 0 },
} as const;
export type ScenarioName = keyof typeof SCENARIOS;
export const SCENARIO_NAMES = Object.keys(SCENARIOS) as ScenarioName[];

const flag = z.preprocess((v) => (v === 'on' || v === 'true' || v === '1' ? true : v === 'false' || v === '0' || v === 'off' ? false : v), z.boolean());
const int = (lo: number, hi: number) => z.preprocess((v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : v), z.number().int().min(lo).max(hi));

/** What may be sent: a scenario, the level of the first ad, and any field by itself. Empty fields are left out. */
export const scheduleInput = z.object({
  platform: z.enum(['both', 'ios', 'android']).default('both'),
  scenario: z.enum(SCENARIO_NAMES as [ScenarioName, ...ScenarioName[]]).optional(),
  interFromLevel: int(1, 100_000).optional(),
  interFrequency: int(0, 86_400).optional(),
  interEvery: int(1, 20).optional(),
  interGraceSeconds: int(0, 3600).optional(),
  interOnWin: flag.optional(),
  interOnLose: flag.optional(),
  interOnQuit: flag.optional(),
  interOnEveryTry: flag.optional(),
});
export type ScheduleInput = z.infer<typeof scheduleInput>;

/** Empty strings from a form are fields not sent. */
export function cleanForm(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body ?? {}).filter(([, v]) => !(typeof v === 'string' && v.trim() === '')));
}

/** The fields to write: the scenario's, with the ones sent by themselves over them. */
export function scheduleOf(input: ScheduleInput): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (input.scenario) {
    const { label: _label, ...fields } = SCENARIOS[input.scenario];
    Object.assign(out, fields, { interScenario: input.scenario, interOnEveryTry: false });
  }
  for (const key of ['interFromLevel', 'interFrequency', 'interEvery', 'interGraceSeconds', 'interOnWin', 'interOnLose', 'interOnQuit', 'interOnEveryTry'] as const) {
    if (input[key] !== undefined) out[key] = input[key];
  }
  if (!input.scenario && Object.keys(out).some((k) => k !== 'interFromLevel')) out.interScenario = 'ozel';
  return out;
}
