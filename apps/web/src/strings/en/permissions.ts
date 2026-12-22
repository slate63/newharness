export const permissions = {
  title: "Always allowed", help: "Commands that no longer ask for permission, each in one workspace. You add one with \"Always allow\" on a permission request.", empty: "Nothing is always allowed. Every command asks first where the mode says so.", remove: (rule: string) => `Stop always allowing ${rule}`, added: (when: string) => `Added ${when}`,
} as const;
