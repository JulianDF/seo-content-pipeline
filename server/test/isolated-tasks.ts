/** Functions that `uploads-hostile.test.ts` runs through `runIsolated`. */

export const echo = (value: unknown) => value;

export const secretsSeen = () => Object.keys(process.env).filter((k) => /SECRET|DATABASE/.test(k));

export function fail(): never {
  throw new Error("task broke");
}

export function spin(): never {
  for (;;);
}

export function fillMemory(): never {
  const kept: number[][] = [];
  for (;;) kept.push(Array.from({ length: 10_000 }, (_, i) => i));
}
