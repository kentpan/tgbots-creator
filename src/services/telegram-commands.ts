export const EMPTY_COMMAND_NAME = "empty";

export function filterTelegramMenuCommands<T extends { name: string }>(items: readonly T[]): T[] {
  if (items.some((item) => item.name === EMPTY_COMMAND_NAME)) return [];
  return [...items];
}
