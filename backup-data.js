'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function isWithin(directory, target) {
  const relative = path.relative(directory, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function main() {
  const destination = process.argv[2];
  if (!destination) {
    throw new Error('Provide a new backup directory, for example: npm run backup -- D:\\ResolveTrackBackups\\snapshot-2026-12-17');
  }

  const dbPath = path.resolve(process.env.DATABASE_PATH || path.join(__dirname, 'resolvetrack.db'));
  const evidenceDir = path.resolve(process.env.EVIDENCE_DIR || path.join(__dirname, 'private-evidence'));
  const publicDir = path.resolve(__dirname, 'squid4');
  const backupDir = path.resolve(destination);
  if (fs.existsSync(backupDir)) throw new Error('The backup destination already exists. Choose a new, empty directory.');
  if (isWithin(evidenceDir, backupDir) || isWithin(publicDir, backupDir)) {
    throw new Error('Store backups outside the evidence and public website directories.');
  }
  if (!fs.existsSync(dbPath) || !fs.existsSync(evidenceDir)) {
    throw new Error('The configured database or evidence directory does not exist; nothing was backed up.');
  }

  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  let stagingDir;
  let dbClosed = false;
  try {
    fs.mkdirSync(path.dirname(backupDir), { recursive: true });
    stagingDir = fs.mkdtempSync(path.join(path.dirname(backupDir), `.${path.basename(backupDir)}.tmp-`));
    const backupDbPath = path.join(stagingDir, path.basename(dbPath));
    const backupEvidenceDir = path.join(stagingDir, 'evidence');
    await db.backup(backupDbPath);
    fs.cpSync(evidenceDir, backupEvidenceDir, { recursive: true, errorOnExist: true });
    db.close();
    dbClosed = true;
    fs.renameSync(stagingDir, backupDir);
  } catch (error) {
    if (!dbClosed) {
      try {
        db.close();
      } catch (closeError) {
        console.error(`Could not close the source database cleanly: ${closeError.message}`);
      }
    }
    if (stagingDir && fs.existsSync(stagingDir)) {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch (cleanupError) {
        throw new Error(`${error.message}; temporary backup cleanup failed at ${stagingDir}: ${cleanupError.message}`);
      }
    }
    throw error;
  }
  console.log(`Database backup: ${path.join(backupDir, path.basename(dbPath))}`);
  console.log(`Evidence backup: ${path.join(backupDir, 'evidence')}`);
}

main().catch((error) => {
  console.error(`Backup failed: ${error.message}`);
  process.exitCode = 1;
});
