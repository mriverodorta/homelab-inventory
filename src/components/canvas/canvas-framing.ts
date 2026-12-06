// v12 numeric padding p used (1 - 1 / (1 + p)) / 2 of each viewport axis per side.
export const CANVAS_INITIAL_FIT_PADDING = `${(1 - 1 / 1.1) * 50}%` as const
export const CANVAS_FIT_ALL_PADDING = { top: '12%', right: '6%', bottom: '12%', left: '30%' } as const
