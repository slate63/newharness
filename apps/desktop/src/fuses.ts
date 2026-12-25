/**
 * Switches inside Electron's program itself, set once when the app is packed. The names are those of `@electron/fuses`.
 * Without them another program on the computer could start this app as a plain Node and use whatever rights the person gave it.
 */
export const fuses = {
  RunAsNode: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  GrantFileProtocolExtraPrivileges: false,
  EnableCookieEncryption: true,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
} as const;
