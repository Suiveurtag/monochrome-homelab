/* eslint-disable no-undef */

// music_tracks was created without autodate fields, so the Upload page could not
// tell when a song arrived. Add them, then date existing songs from their audio file.
migrate(
    (app) => {
        const collection = app.findCollectionByNameOrId('music_tracks');
        let changed = false;
        if (!collection.fields.getByName('created')) {
            collection.fields.add(new AutodateField({ name: 'created', onCreate: true }));
            changed = true;
        }
        if (!collection.fields.getByName('updated')) {
            collection.fields.add(new AutodateField({ name: 'updated', onCreate: true, onUpdate: true }));
            changed = true;
        }
        if (changed) app.save(collection);

        const storage = `${app.dataDir()}/storage/${collection.id}`;
        const fallback = new Date().toISOString().replace('T', ' ');
        for (const record of app.findAllRecords('music_tracks')) {
            if (record.getString('created')) continue;
            let value = fallback;
            try {
                const info = $os.stat(`${storage}/${record.id}/${record.getString('audio')}`);
                const seconds = Number(info.modTime().unix());
                if (seconds > 0) value = new Date(seconds * 1000).toISOString().replace('T', ' ');
            } catch (_) {
                // Remote storage or a missing file: keep the migration time.
            }
            app.db()
                .newQuery('UPDATE music_tracks SET created = {:value}, updated = {:value} WHERE id = {:id}')
                .bind({ value, id: record.id })
                .execute();
        }
    },
    (app) => {
        const collection = app.findCollectionByNameOrId('music_tracks');
        for (const name of ['created', 'updated']) {
            const field = collection.fields.getByName(name);
            if (field) collection.fields.removeById(field.id);
        }
        app.save(collection);
    }
);
