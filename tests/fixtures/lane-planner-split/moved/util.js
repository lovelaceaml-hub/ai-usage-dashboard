// helper and PATTERN moved here from app.js, with different indentation.
export const PATTERN = /[{}]\/(?:x|y)/g;

export function helper(a,   b) {
    return a / b + '}';
}
