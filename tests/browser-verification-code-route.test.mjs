import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSER_SIGNIN_INSTRUCTIONS, BROWSER_SIGNIN_TOOL, BROWSER_VERIFICATION_GUIDANCE } from '../lib/browser-signin.mjs';
import { capabilityGuidance } from '../lib/tool-routing.mjs';

const signInTool = {
  name: 'relay_browser_signin',
  description: 'Report a website blocker.',
  inputSchema: { type: 'object', properties: { action: { enum: ['report'] } } },
};

test('An emailed verification code is a route the agent takes itself, not a prerequisite for the user', () => {
  assert.match(BROWSER_VERIFICATION_GUIDANCE, /mailbox/i);
  assert.match(BROWSER_VERIFICATION_GUIDANCE, /a gmail\.com address is mail\.google\.com/i);
  assert.match(BROWSER_VERIFICATION_GUIDANCE, /90-second delivery window/i);
  assert.match(BROWSER_VERIFICATION_GUIDANCE, /do not hand a code back to the user/i);
  assert.match(BROWSER_VERIFICATION_GUIDANCE, /never request a new code/i);
  assert.match(BROWSER_VERIFICATION_GUIDANCE, /credential route there first/i);
  assert.match(BROWSER_SIGNIN_INSTRUCTIONS, /do not ask the user for the code/i);
  assert.match(BROWSER_SIGNIN_INSTRUCTIONS, /read it from that mailbox in the contained browser/i);
  assert.match(BROWSER_SIGNIN_TOOL.description, /not a blocker to report/i);
});

test('The attached-tool routing note tells the model to read an emailed code itself', () => {
  const guidance = capabilityGuidance([signInTool], { planningMode: 'off' });
  assert.match(guidance, /read from that mailbox in the contained browser/i);
  assert.match(guidance, /not a prerequisite for the user to act/i);
});
