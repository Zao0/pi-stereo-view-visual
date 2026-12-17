export interface BroCommandCompletion {
  value: string;
  label: string;
  description?: string;
}

const BRO_SUBCOMMANDS: readonly BroCommandCompletion[] = [
  { value: "open", label: "open", description: "Open the Bro window in Activity (restores the saved thread)" },
  { value: "close", label: "close", description: "Close the Bro window and save the thread" },
];

/** Argument completion for `/bro`: the main editor only supports `open` and `close`. */
export function completeBroArguments(argumentPrefix: string): BroCommandCompletion[] | null {
  const prefix = argumentPrefix.trimStart().toLowerCase();
  if (prefix === "") return [...BRO_SUBCOMMANDS];
  const matches = BRO_SUBCOMMANDS.filter(item => item.value.startsWith(prefix));
  return matches.length > 0 ? [...matches] : null;
}
