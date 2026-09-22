import { thing } from './catalog.js';

// A top-level comment with a brace { that must not count.
let state = null;
let nextSeq = 0;

const PATTERN = /[{}]\/(?:x|y)/g;
const LABEL = `count: ${`${1 + 2}`} {`;

function helper(a, b) {
  return a / b + '}';
}

async function loadThing() {
  const x = await thing();
  state = { x };
  return x;
}

function render() {
  if (state) {
    return `<p>${state.x}</p>`;
  } else {
    return '';
  }
}

state = { x: 0 };

boot();

export { state, helper, render };
