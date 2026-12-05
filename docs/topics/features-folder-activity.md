# Folder activity in Sync Status

Recent activity includes confirmed folder creations and moves. A Watch creation appears as soon as Nextcloud acknowledges its MKCOL. A confirmed move appears once with both paths. Folder entries retain their timestamps after reload and display as text. Actions sent to Nextcloud follow the Uploaded filter, and folders created locally by sync follow the Downloaded filter.

The change records the existing MKCOL result and MOVE completion. It reuses the 24-hour history store and adds optional folder metadata to existing entries. Existing note entries can be read by either version. The integrated engine records moves when the pending operation commits, including recovery after a lost response. It composes this reporting step with the existing persistent folder-move topic.

## Verification

The unit checks cover concurrent callers sharing one MKCOL, an existing target after ancestor creation, Watch persistence without duplicate rows, and rendering a legacy note next to folder entries after reload. The integration checks actual empty-folder creation in both directions and recovery of a confirmed MOVE across a Team Folder boundary.
