// "shift" sits one row above "code": the rows pair up by index, with a blank row at the end of
// `left` and at the start of `right`.
export const logo = {
  left: [
    "     ▄      ▄▄▄ ▄  ",
    "█▀▀▀ █▀▀▄ ▀ █▄  █▀▀",
    "▀▀▀█ █__█ █ █   █  ",
    "▀▀▀▀ ▀~~▀ ▀ ▀   ▀▀▀",
    "                   ",
  ],
  right: [
    "                   ",
    "             ▄     ",
    "█▀▀▀ █▀▀█ █▀▀█ █▀▀█",
    "█___ █__█ █__█ █^^^",
    "▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀",
  ],
}

/** shiftcode's one-letter mark, for the narrow logo and the mini splash. */
export const mark = ["    ", "█▀▀▀", "▀▀▀█", "▀▀▀▀"]

export const go = {
  left: ["    ", "█▀▀▀", "█_^█", "▀▀▀▀"],
  right: ["    ", "█▀▀█", "█__█", "▀▀▀▀"],
}
