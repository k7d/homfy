// ANSI color helpers for CLI output.
// Colors are disabled when NO_COLOR env var is set or --no-color is passed.

let enabled = !process.env.NO_COLOR;

export const setColorEnabled = (value: boolean) => {
  enabled = value;
};

const ansi = (code: string) => (text: string) => (enabled ? `\x1b[${code}m${text}\x1b[0m` : text);

export const black = ansi("30");
export const red = ansi("31");
export const green = ansi("32");
export const orange = ansi("33");
export const blue = ansi("34");
export const purple = ansi("35");
export const lightGray = ansi("37");
export const gray = ansi("90");
