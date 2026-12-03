import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { renderRoomWidget } from '../src/room-widget.mjs';

test('room picker filters the full selected interval without rerunning the scan', async () => {
  const html = await renderRoomWidget({
    date: '2026-12-10', start_time: '14:00', end_time: '16:00', checked_at: '2026-12-03T10:00:00Z',
    status: 'partial', truncated_partitions: 0, missing_locations: [{ location: 'W3' }],
    rooms: [
      { room: 'E2-DR1', location: 'E2', capacity: 8, windows: [{ start: '14:00', end: '15:00' }] },
      { room: 'E6-DR2', location: 'E6', capacity: 8, windows: [{ start: '14:30', end: '16:00' }] },
    ],
  });

  function element() {
    return { children: [], style: {}, options: [], events: {}, value: '',
      add(option) { this.options.push(option); if (this.options.length === 1) this.value = option.value; },
      append(child) { this.children.push(child); },
      replaceChildren() { this.children = []; this.options = []; this.value = ''; },
      setAttribute() {}, focus() {},
      addEventListener(name, listener) { this.events[name] = listener; },
    };
  }
  const nodes = new Map();
  const getElementById = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  getElementById('snapshot').textContent = html.match(/id="snapshot" type="application\/json">([^<]+)/)[1];
  getElementById('building').add({ value: '' });
  const script = html.match(/<script>\s*([\s\S]+?)<\/script>/)[1];
  runInNewContext(script, { document: { getElementById, createElement: element },
    Option: function Option(label, value) { this.label = label; this.value = String(value); },
  });
  const roomLabels = () => getElementById('rooms').children.map(row => row.children[0].textContent);
  assert.deepEqual(roomLabels(), ['E2-DR1']);
  assert.match(getElementById('coverage').textContent, /Unchecked: W3/);
  const duration = getElementById('duration');
  duration.value = '60';
  duration.events.change();
  const start = getElementById('start');
  start.value = '900';
  start.events.change();
  assert.deepEqual(roomLabels(), ['E6-DR2']);
  getElementById('rooms').children[0].children[0].events.click();
  assert.equal(getElementById('choice').textContent, 'E6-DR2 · 15:00–16:00 SGT');
});

test('portal data stays inside the widget data block', async () => {
  const html = await renderRoomWidget({ date: '2026-12-10', start_time: '14:00', end_time: '16:00',
    checked_at: '2026-12-03T10:00:00Z', status: 'complete', missing_locations: [], rooms: [
      { room: '</script><script>alert(1)</script>', location: 'E2', capacity: 8, windows: [] },
    ] });
  assert.doesNotMatch(html, /<script>alert\(1\)/);
  assert.match(html, /\\u003c\/script>/);
});
