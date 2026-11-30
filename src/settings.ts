import { App, PluginSettingTab, Setting } from 'obsidian';
import { TYPES } from './format';
import type TicketsPlugin from './main';

export interface TicketsSettings {
	folder: string;
	prefix: string;
	assignee: string;
	type: string;
	priority: number;
}

// Unchanged from tk-bridge 0.1.0 in this step; neutral defaults come next (vau-rsgh).
export const DEFAULT_SETTINGS: TicketsSettings = {
	folder: 'Tickets',
	prefix: 'mar',
	assignee: 'Mark Hougaard',
	type: 'task',
	priority: 2,
};

type TextKey = 'folder' | 'prefix' | 'assignee';

export class TicketsSettingTab extends PluginSettingTab {
	plugin: TicketsPlugin;

	constructor(app: App, plugin: TicketsPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const s = this.plugin.settings;
		const save = () => void this.plugin.saveSettings();
		const text = (name: string, desc: string, key: TextKey) =>
			new Setting(containerEl).setName(name).setDesc(desc)
				.addText((t) => t.setValue(String(s[key])).onChange((v) => { s[key] = v.trim(); save(); }));
		text('Tickets folder', 'Folder tk reads (via the .tickets symlink).', 'folder');
		text('ID prefix', 'New IDs look like <prefix>-a1b2.', 'prefix');
		text('Assignee', "Written to new tickets, like tk's git user.name default.", 'assignee');
		new Setting(containerEl).setName('Default type')
			.addDropdown((d) => {
				for (const t of TYPES) d.addOption(t, t);
				d.setValue(s.type).onChange((v) => {
					s.type = v;
					save();
				});
			});
		new Setting(containerEl).setName('Default priority').setDesc('0 = highest')
			.addDropdown((d) => {
				for (const p of [0, 1, 2, 3, 4]) d.addOption(String(p), String(p));
				d.setValue(String(s.priority)).onChange((v) => {
					s.priority = Number(v);
					save();
				});
			});
	}
}
