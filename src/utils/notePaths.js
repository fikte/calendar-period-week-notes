// Obsidian vault lookups use relative paths, even for notes in the vault root.
export function vaultPath(...parts) {
    return parts.join('/').split('/').filter(Boolean).join('/');
}

export async function ensureNoteFolders(vault, path) {
    const folders = path.split('/').slice(0, -1);
    let parent = '';
    for (const folder of folders) {
        parent = vaultPath(parent, folder);
        if (!vault.getAbstractFileByPath(parent)) await vault.createFolder(parent);
    }
}
