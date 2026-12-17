export interface CommandArgumentCompletion {
  value: string;
  label: string;
  description?: string;
}

const PLAN_COMMAND_COMPLETIONS: readonly CommandArgumentCompletion[] = [
  { value: "start", label: "start", description: "Enter Plan mode, then describe the task" },
  { value: "grill", label: "grill", description: "Deep interview on the plan" },
  { value: "show", label: "show", description: "Focus the plan in the Visual view" },
  { value: "tools", label: "tools", description: "Pick the tools Plan mode may use" },
  { value: "exit", label: "exit", description: "Leave Plan mode" },
];

export function completePlanArguments(argumentPrefix: string): CommandArgumentCompletion[] | null {
  const prefix = argumentPrefix.trimStart().toLowerCase();
  if (prefix === "") return [...PLAN_COMMAND_COMPLETIONS];
  if (/\s/.test(prefix)) return null;

  const matches = PLAN_COMMAND_COMPLETIONS.filter((item) => item.value.startsWith(prefix));
  return matches.length > 0 ? [...matches] : null;
}
