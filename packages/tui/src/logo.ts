import { Product } from "@opencode/util/product"

const opencode = {
  left: ["                   ", "█▀▀█ █▀▀█ █▀▀█ █▀▀▄", "█__█ █__█ █^^^ █__█", "▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀~~▀"],
  right: ["             ▄     ", "█▀▀▀ █▀▀█ █▀▀█ █▀▀█", "█___ █__█ █__█ █^^^", "▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀"],
}

// shiftcode: "shift" sits one row above "code". Rows pair up by index, so each half is padded with a blank row.
const shiftcode = {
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

export const logo = Product.shiftcode ? shiftcode : opencode

export const go = {
  left: ["    ", "█▀▀▀", "█_^█", "▀▀▀▀"],
  right: Product.shiftcode ? ["    ", "█▀▀▀", "▀▀▀█", "▀▀▀▀"] : ["    ", "█▀▀█", "█__█", "▀▀▀▀"],
}
