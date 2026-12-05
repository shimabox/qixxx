import { describe, expect, it } from 'vitest';
import { boardDrawsWisps, type BoardSources } from './replayView';
import type { GameSession, SessionStatus } from './core/session';
import type { ReplayEngine } from './core/replayEngine';

const liveAt = (status: SessionStatus) => ({ getStatus: () => status }) as unknown as GameSession;
const engine = {} as ReplayEngine;

interface Case {
  viewMode: 'live' | 'replay';
  status: SessionStatus;
  replay: boolean;
  demo: boolean;
}

function sources(o: Partial<Case>): BoardSources {
  return {
    viewMode: o.viewMode ?? 'live',
    live: liveAt(o.status ?? 'title'),
    replay: o.replay ? engine : null,
    titleDemo: { getShownEngine: () => (o.demo ? engine : null) },
  };
}

describe('boardDrawsWisps', () => {
  it('draws none on the live Title screen with no demo and no replay', () => {
    expect(boardDrawsWisps(sources({}))).toBe(false);
  });

  it('draws them on the Title demo board', () => {
    expect(boardDrawsWisps(sources({ demo: true }))).toBe(true);
  });

  it('draws them on a ranking replay, the live run waiting on Title behind it', () => {
    expect(boardDrawsWisps(sources({ viewMode: 'replay', replay: true }))).toBe(true);
    expect(boardDrawsWisps(sources({ viewMode: 'replay', replay: true, demo: true }))).toBe(true);
  });

  it('draws them on every live status past Title', () => {
    for (const status of ['playing', 'stageclear', 'gameover'] as const) expect(boardDrawsWisps(sources({ status }))).toBe(true);
  });

  it('draws none while the live Title board is the one shown around a replay opening or closing', () => {
    expect(boardDrawsWisps(sources({ viewMode: 'replay' }))).toBe(false);
    expect(boardDrawsWisps(sources({ replay: true }))).toBe(false);
    expect(boardDrawsWisps(sources({ replay: true, demo: true }))).toBe(false);
  });

  it('is false only for the Title board with neither the demo nor a replay on it', () => {
    for (const viewMode of ['live', 'replay'] as const) {
      for (const status of ['title', 'playing', 'stageclear', 'gameover'] as const) {
        for (const replay of [false, true]) {
          for (const demo of [false, true]) {
            const replayShown = viewMode === 'replay' && replay;
            const demoShown = viewMode === 'live' && !replay && status === 'title' && demo;
            const stillTitle = status === 'title' && !replayShown && !demoShown;
            expect(boardDrawsWisps(sources({ viewMode, status, replay, demo })), JSON.stringify({ viewMode, status, replay, demo })).toBe(
              !stillTitle
            );
          }
        }
      }
    }
  });
});
