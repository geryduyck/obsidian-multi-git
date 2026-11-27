/**
 * Every user-facing string lives here, in British English, so the wording can be reviewed in one place.
 * Later milestones add their own sections.
 */
export const STRINGS = {
  plugin: {
    name: 'Multi Git',
  },
  commands: {
    open: 'Open Multi Git',
  },
  view: {
    title: 'Multi Git',
    placeholder: 'Your repositories will appear here.',
  },
  settings: {
    placeholderName: 'Repository settings',
    placeholderDesc: 'Options for finding and managing repositories will appear here.',
  },
} as const;
