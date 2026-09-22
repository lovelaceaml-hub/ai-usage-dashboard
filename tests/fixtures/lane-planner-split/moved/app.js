import { thing } from './catalog.js';
import { helper, PATTERN } from './util.js';

// A top-level comment with a brace { that must not count.
let state = null;
let nextSeq = 0;

const LABEL = `count: ${`${1 + 2}`} {`;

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
