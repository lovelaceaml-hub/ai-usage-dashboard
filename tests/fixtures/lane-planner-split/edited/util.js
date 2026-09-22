// helper moved here from app.js, but its body was edited on the way.
export const PATTERN = /[{}]\/(?:x|y)/g;

export function helper(a, b) {
  return a * b + '}';
}
