import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMemoryStorage } from '@dirijen/web-sdk/client';
import {
  AGENT_BODY_SPECS,
  AGENT_EYE_SPECS,
  AGENT_PALETTE_SPECS,
  AgentAvatar,
  resolveAgentAvatar,
} from '@dirijen/web-sdk/ui';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  getAgentAvatarCustomization,
  resetAgentAvatarCustomization,
  resolveAgentAvatarCustomization,
  setAgentAvatarCustomization,
} from '../src/client/lib/agent-avatar-store.ts';

describe('AgentAvatar primitive', () => {
  it('deterministically resolves body, eye, and 2-color palette from id', () => {
    const first = resolveAgentAvatar('architect');
    const second = resolveAgentAvatar('architect');
    assert.deepEqual(first, second);

    assert.equal(
      AGENT_BODY_SPECS.some((b) => b.id === first.body.id),
      true,
    );
    assert.equal(
      AGENT_EYE_SPECS.some((e) => e.id === first.eye.id),
      true,
    );
    assert.equal(
      AGENT_PALETTE_SPECS.some((p) => p.id === first.palette.id),
      true,
    );

    const distinctIds = ['architect', 'reviewer', 'helper', 'greeter', 'builder', 'debugger'];
    const signatures = new Set(
      distinctIds.map((id) => {
        const resolved = resolveAgentAvatar(id);
        return `${resolved.body.id}|${resolved.eye.id}|${resolved.palette.id}`;
      }),
    );
    assert.equal(signatures.size > 3, true);
  });

  it('renders SVG with strictly 2 colors and supports user overrides', () => {
    const html = renderToStaticMarkup(
      createElement(AgentAvatar, {
        id: 'helper',
        size: 24,
        animation: 'bounce',
        body: 'blob',
        eye: 'oval',
        bodyColor: '#112233',
        eyeColor: '#AABBCC',
      }),
    );

    assert.equal(html.includes('data-ui="agent-avatar"'), true);
    assert.equal(html.includes('data-body="blob"'), true);
    assert.equal(html.includes('data-eye="oval"'), true);
    assert.equal(html.includes('dirijen-agent-bounce'), true);
    assert.equal(html.includes('fill="#112233"'), true);
    assert.equal(html.includes('fill="#AABBCC"'), true);
  });

  it('supports lifecycle expressions, directional gaze, and expanded silhouette/eye choices', () => {
    for (const id of ['clover', 'droplet', 'hexagon', 'starpuff']) {
      assert.equal(
        AGENT_BODY_SPECS.some((body) => body.id === id),
        true,
      );
    }
    for (const id of ['brows', 'sparkle']) {
      assert.equal(
        AGENT_EYE_SPECS.some((eye) => eye.id === id),
        true,
      );
    }
    const html = renderToStaticMarkup(
      createElement(AgentAvatar, {
        id: 'reviewer',
        size: 32,
        animation: 'none',
        expression: 'wide',
        bodyColor: '#112233',
        eyeColor: '#AABBCC',
      }),
    );
    assert.equal(html.includes('data-expression="wide"'), true);
    assert.equal(html.includes('fill="#112233"'), true);
    assert.equal(html.includes('fill="#AABBCC"'), true);
    assert.equal(html.includes('data-animation="none"'), true);

    const looked = renderToStaticMarkup(
      createElement(AgentAvatar, {
        id: 'reviewer',
        size: 32,
        animation: 'none',
        look: { x: 0.5, y: -0.4 },
      }),
    );
    assert.match(looked, /translate\(0\.55 -0\.22\)/);

    const lookedWide = renderToStaticMarkup(
      createElement(AgentAvatar, {
        id: 'reviewer',
        size: 32,
        animation: 'none',
        expression: 'wide',
        look: { x: 0.5, y: -0.4 },
      }),
    );
    assert.match(lookedWide, /translate\(0\.39 -0\.15\)/);
  });

  it('persists and resets user customizations via KeyValueStorage', () => {
    const storage = createMemoryStorage();
    assert.equal(getAgentAvatarCustomization('custom-agent', storage), undefined);

    setAgentAvatarCustomization(
      'custom-agent',
      { body: 'cloud', eye: 'wink', bodyColor: '#FFEEAA', eyeColor: '#221100' },
      storage,
    );
    assert.deepEqual(getAgentAvatarCustomization('custom-agent', storage), {
      body: 'cloud',
      eye: 'wink',
      bodyColor: '#FFEEAA',
      eyeColor: '#221100',
    });

    resetAgentAvatarCustomization('custom-agent', storage);
    assert.equal(getAgentAvatarCustomization('custom-agent', storage), undefined);
  });
});

describe('agent avatar store isolation and role fallback', () => {
  it('bypasses the module cache for explicit storage and resolves role fallbacks', () => {
    const first = createMemoryStorage();
    const second = createMemoryStorage();
    setAgentAvatarCustomization('explicit-agent', { body: 'cloud' }, first);
    assert.deepEqual(getAgentAvatarCustomization('explicit-agent', first), { body: 'cloud' });
    assert.equal(getAgentAvatarCustomization('explicit-agent', second), undefined);

    setAgentAvatarCustomization('role:reviewer', { palette: 'sage' }, first);
    assert.deepEqual(resolveAgentAvatarCustomization(['profile-x', 'role:reviewer'], first), {
      palette: 'sage',
    });
    assert.equal(resolveAgentAvatarCustomization(['profile-x', 'role:reviewer'], second), undefined);
  });
});
