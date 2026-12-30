import assert from 'node:assert/strict';
import test from 'node:test';
import { vaultPath, ensureNoteFolders } from '../src/utils/notePaths.js';

test('daily note lookups use the same vault path with or without a leading slash (#34)', () => {
    for (const folder of ['diary', '/diary', '//diary//']) {
        assert.equal(vaultPath(folder, '2026-08-02.md'), 'diary/2026-08-02.md');
    }
});

test('root notes need no folder creation', async () => {
    for (const folder of ['', '/', undefined]) {
        const path = vaultPath(folder, '2026-31.md');
        assert.equal(path, '2026-31.md');
        await ensureNoteFolders({}, path);
    }
});

test('nested date formats create only missing folders in order', async () => {
    const created = [];
    const vault = {
        getAbstractFileByPath: path => path === '日志',
        createFolder: async path => created.push(path)
    };
    const path = vaultPath('/日志//日记/', '2026/08/02.md');
    assert.equal(path, '日志/日记/2026/08/02.md');
    await ensureNoteFolders(vault, path);
    assert.deepEqual(created, ['日志/日记', '日志/日记/2026', '日志/日记/2026/08']);
});
