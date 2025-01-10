#!/usr/bin/env node
/**
 * Codemod: Tokenize Hard-Coded Tailwind Hex Classes into Semantic JetBrains (`jb-*`) Tokens.
 *
 * Usage:
 *   node scripts/tokenize-colors.mjs [--dry-run] [--target src]
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const isDryRun = process.argv.includes('--dry-run');
const targetArg = process.argv.find((a) => a.startsWith('--target='));
const targetDir = targetArg ? targetArg.split('=')[1] : 'src';
const scanDir = path.resolve(PROJECT_ROOT, targetDir);

// Mapping from hex arbitrary Tailwind classes to semantic jb-* tokens
const COLOR_MAP = new Map([
  // Backgrounds
  ['bg-[#1e1f22]', 'bg-jb-bg'],
  ['bg-[#222427]', 'bg-jb-bg'],
  ['bg-[#232529]', 'bg-jb-bg'],
  ['bg-[#26282b]', 'bg-jb-bar'],
  ['bg-[#25272a]', 'bg-jb-panel'],
  ['bg-[#2b2d30]', 'bg-jb-sidebar'],
  ['bg-[#2d2f34]', 'bg-jb-hover'],
  ['bg-[#323438]', 'bg-jb-hover'],
  ['bg-[#43454b]', 'bg-jb-hover'],
  ['bg-[#2e436e]', 'bg-jb-active'],
  ['bg-[#2E436E]', 'bg-jb-active'],
  ['bg-[#26344E]', 'bg-jb-active'],
  ['bg-[#2A3E66]', 'bg-jb-active'],
  ['bg-[#2E3C4E]', 'bg-jb-active'],
  ['bg-[#344E80]', 'bg-jb-active'],
  ['bg-[#385285]', 'bg-jb-active'],
  ['bg-[#3574F0]', 'bg-jb-blue'],
  ['bg-[#3574f0]', 'bg-jb-blue'],
  ['bg-[#499c54]', 'bg-jb-green'],
  ['bg-[#3B3325]', 'bg-jb-vcsIgnored/20'],
  ['bg-[#E65100]', 'bg-jb-amber'],

  // Borders
  ['border-[#3574F0]', 'border-jb-activeBorder'],
  ['border-[#3574f0]', 'border-jb-activeBorder'],
  ['border-[#3b3e43]', 'border-jb-border'],
  ['border-[#43454b]', 'border-jb-borderLight'],
  ['border-[#4b4e54]', 'border-jb-borderLight'],
  ['border-[#3d5677]', 'border-jb-activeBorder/60'],
  ['border-[#499c54]', 'border-jb-green'],
  ['border-[#6b5a34]', 'border-jb-amber/40'],

  // Text colors
  ['text-[#589DF6]', 'text-jb-blue'],
  ['text-[#82aaff]', 'text-jb-blue'],
  ['text-[#A8C7FA]', 'text-jb-cyan'],
  ['text-[#59A869]', 'text-jb-green'],
  ['text-[#629755]', 'text-jb-green'],
  ['text-[#70be80]', 'text-jb-green'],
  ['text-[#73C991]', 'text-jb-vcsAdded'],
  ['text-[#6897BB]', 'text-jb-vcsModified'],
  ['text-[#C75450]', 'text-jb-red'],
  ['text-[#E5534B]', 'text-jb-red'],
  ['text-[#d46d6a]', 'text-jb-vcsDeleted'],
  ['text-[#84532D]', 'text-jb-vcsIgnored'],
  ['text-[#a0683a]', 'text-jb-vcsIgnored'],
  ['text-[#E2C08D]', 'text-jb-amber'],
]);

function getSourceFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', 'dist', 'dist-electron', '.git'].includes(entry.name)) {
        results.push(...getSourceFiles(fullPath));
      }
    } else if (/\.(tsx?|jsx?|html|css)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function run() {
  console.log(`\x1b[36m[tokenize-colors]\x1b[0m Scanning ${scanDir} (Dry Run: ${isDryRun})...`);
  const files = getSourceFiles(scanDir);
  let totalReplacements = 0;
  let modifiedFilesCount = 0;

  for (const file of files) {
    const relativePath = path.relative(PROJECT_ROOT, file);
    let content = fs.readFileSync(file, 'utf8');
    let modified = false;
    let fileReplacements = 0;

    for (const [target, replacement] of COLOR_MAP) {
      if (content.includes(target)) {
        const count = content.split(target).length - 1;
        fileReplacements += count;
        content = content.replaceAll(target, replacement);
        modified = true;
      }
    }

    if (modified) {
      modifiedFilesCount++;
      totalReplacements += fileReplacements;
      console.log(`  \x1b[33m~\x1b[0m ${relativePath}: ${fileReplacements} replacement(s)`);
      if (!isDryRun) {
        fs.writeFileSync(file, content, 'utf8');
      }
    }
  }

  console.log('\n\x1b[32m[Summary]\x1b[0m');
  console.log(`  Files scanned:      ${files.length}`);
  console.log(`  Files modified:     ${modifiedFilesCount}`);
  console.log(`  Total replacements: ${totalReplacements}`);
  if (isDryRun) {
    console.log('  \x1b[33m(Dry run active: No files were changed on disk)\x1b[0m');
  }
}

run();
