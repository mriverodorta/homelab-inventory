// Preserve v12's numeric 0.14 padding, not 14% per side or v13's 0.14 pixels.
export const VIEWER_FIT_PADDING = `${(1 - 1 / 1.14) * 50}%` as const
