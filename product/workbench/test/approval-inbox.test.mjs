import assert from 'node:assert/strict';
import test from 'node:test';
import { approvalInbox } from '../desktop/approval-inbox.mjs';

const request = { id: 'approval-1', chat: 'writer', title: '简报', bot: '图文专员' };

test('desktop tests receive pending approvals without alerting the desktop', () => {
  const inbox = approvalInbox({ muted: true, notify: assert.fail });
  inbox.add(request);
  assert.deepEqual([...inbox.pending.values()], [request]);
  inbox.remove(request.id);
  assert.equal(inbox.pending.size, 0);
});

test('repeated approval events alert once and settled approvals withdraw their alert', () => {
  const shown = [], dismissed = [];
  const inbox = approvalInbox({ notify(entry) {
    shown.push(entry.id);
    return () => dismissed.push(entry.id);
  } });
  inbox.add(request);
  inbox.add(request);
  inbox.add({ ...request, id: 'approval-2' });
  inbox.remove(request.id);
  inbox.remove(request.id);
  assert.deepEqual(shown, ['approval-1', 'approval-2']);
  assert.deepEqual(dismissed, ['approval-1']);
  inbox.clear();
  assert.deepEqual(dismissed, ['approval-1', 'approval-2']);
});
