// Stands in for services/api in the Profile tests: a server that keeps one profile, applies a
// section save as the real one does (base must be what is stored, or the value already is), and
// can be told to fail in the ways a network does.
import { vi } from 'vitest';
import type { ProfileData, ProfileResponse, ProfileVersion, ProfileVersionDetail } from '@/types/api';

type Plan =
  | { kind: 'lost' }
  | { kind: 'lost-applied' }
  | { kind: 'status'; status: number; detail: unknown };

export const fake = {
  data: {} as ProfileData,
  calls: [] as { section: string; base: unknown; value: unknown }[],
  plans: [] as Plan[],
  loads: 0,
  reloadHangs: false,
  reloadFails: false,
  leaving: false,
  /** What the server says the companies are: undefined: worked out here; null: not sent. */
  groups: undefined as number[][] | null | undefined,
  reset(data: ProfileData) {
    fake.data = structuredClone(data);
    fake.calls = [];
    fake.plans = [];
    fake.loads = 0;
    fake.reloadHangs = false;
    fake.reloadFails = false;
    fake.leaving = false;
    fake.groups = undefined;
  },
  /** Somebody else's change, made behind the page's back. */
  setSection(section: string, value: unknown) {
    (fake.data as Record<string, unknown>)[section] = structuredClone(value);
  },
  section(section: string): unknown {
    return (fake.data as Record<string, unknown>)[section];
  },
};

const normal = (section: string, v: unknown) => v ?? (section === 'basics' ? {} : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Companies by employer_group or by name; positions in stored order.
function groups(): number[][] {
  const list = fake.data.experience ?? [];
  const order: string[] = [];
  const by = new Map<string, number[]>();
  list.forEach((e, i) => {
    const key = e.employer_group || (e.company ?? '').trim().toLowerCase() || `#${i}`;
    if (!by.has(key)) {
      by.set(key, []);
      order.push(key);
    }
    by.get(key)!.push(i);
  });
  return order.map((k) => by.get(k)!);
}

function response(): ProfileResponse {
  return {
    id: 'p1',
    data: structuredClone(fake.data),
    ...(fake.groups !== null && { experience_groups: fake.groups ?? groups() }),
    guidance: null,
    generated_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    photo_path: null,
  };
}

export async function getProfile() {
  fake.loads += 1;
  if (fake.reloadHangs && fake.loads > 1) return new Promise<never>(() => {});
  if (fake.reloadFails && fake.loads > 1) throw new Error('Network Error');
  return response();
}

function apply(section: string, base: unknown, value: unknown) {
  const stored = normal(section, fake.section(section));
  if (same(stored, normal(section, base))) (fake.data as Record<string, unknown>)[section] = structuredClone(value);
  else if (!same(stored, value)) {
    throw {
      response: {
        status: 409,
        data: { detail: 'This section was changed somewhere else since you opened it. Nothing was saved.' },
      },
    };
  }
}

export async function saveProfileSection(section: string, base: unknown, value: unknown) {
  fake.calls.push({ section, base: structuredClone(base), value: structuredClone(value) });
  const plan = fake.plans.shift();
  if (plan?.kind === 'lost') throw new Error('Network Error');
  if (plan?.kind === 'lost-applied') {
    apply(section, base, value);
    throw new Error('Network Error');
  }
  if (plan?.kind === 'status') throw { response: { status: plan.status, data: { detail: plan.detail } } };
  apply(section, base, value);
  return response();
}

export const synthesizeProfile = vi.fn((): (() => void) => () => {});
export const isLeaving = () => fake.leaving;
export const isStoringStopped = () => fake.leaving;
export const uploadPhoto = vi.fn();
export const deletePhoto = vi.fn();

// Refinement and earlier versions: the tests set what comes back (see the refine tests).
export const refineProfile = vi.fn((): (() => void) => () => {});
export const acceptRefinement = vi.fn();
export const getProfileVersions = vi.fn(async (): Promise<ProfileVersion[]> => []);
export const getProfileVersion = vi.fn(async (_id: string): Promise<ProfileVersionDetail> => {
  throw new Error('not set');
});
// Like the server: 409 when `base` is not the stored profile, unless that already is the version.
export const putBackVersion = vi.fn(async (_id: string, _base: ProfileData): Promise<ProfileResponse> => {
  throw new Error('not set');
});
export const PUT_BACK_CONFLICT = 'Your profile was changed since this was shown. Nothing was put back.';
export function conflictOnPutBack(version: ProfileData) {
  return async (_id: string, base: ProfileData): Promise<ProfileResponse> => {
    if (same(fake.data, version)) return response();
    if (!same(fake.data, base)) throw { response: { status: 409, data: { detail: PUT_BACK_CONFLICT } } };
    fake.data = structuredClone(version);
    return response();
  };
}
