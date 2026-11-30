import {
	App, PluginSettingTab, Setting, SettingDefinitionItem, normalizePath,
} from 'obsidian';
import { TYPES } from './format';
import type TicketsPlugin from './main';

export interface TicketsSettings {
	folder: string;
	prefix: string;
	assignee: string;
	type: string;
	priority: number;
	syncCheckboxes: boolean;
	convertOnMove: boolean;
	titleAliases: boolean;
}

export const DEFAULT_SETTINGS: TicketsSettings = {
	folder: 'Tickets',
	prefix: 'tix',
	assignee: '',
	type: 'task',
	priority: 2,
	syncCheckboxes: true,
	convertOnMove: true,
	titleAliases: true,
};

const PREFIX_RE = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*$/;

export function isValidPrefix(v: unknown): boolean {
	return typeof v === 'string' && PREFIX_RE.test(v.trim());
}

// Folder path as Obsidian stores it: no leading/trailing slashes; "" stays the default.
export function cleanFolder(v: string): string {
	const p = normalizePath(v.trim());
	return p === '/' || p === '' ? DEFAULT_SETTINGS.folder : p;
}

// Bring loaded or edited values into range, so the rest of the plugin can trust them.
export function sanitize(s: TicketsSettings): TicketsSettings {
	const prio = Number(s.priority);
	return {
		...s,
		folder: cleanFolder(String(s.folder ?? '')),
		prefix: PREFIX_RE.test(String(s.prefix ?? '').trim()) ? String(s.prefix).trim() : DEFAULT_SETTINGS.prefix,
		assignee: String(s.assignee ?? '').trim(),
		type: (TYPES as readonly string[]).includes(s.type) ? s.type : DEFAULT_SETTINGS.type,
		priority: Number.isInteger(prio) && prio >= 0 && prio <= 4 ? prio : DEFAULT_SETTINGS.priority,
		syncCheckboxes: s.syncCheckboxes !== false,
		convertOnMove: s.convertOnMove !== false,
		titleAliases: s.titleAliases !== false,
	};
}

type Key = keyof TicketsSettings;

interface Def {
	key: Key;
	name: string;
	desc: string;
	kind: 'text' | 'folder' | 'dropdown' | 'toggle';
	options?: Record<string, string>;
	placeholder?: string;
	validate?: (v: string) => string | void;
}

// One table drives both the declarative settings (Obsidian 1.13+, searchable)
// and the display() fallback for older versions.
const GENERAL: Def[] = [
	{
		key: 'folder', kind: 'folder', name: 'Tickets folder',
		desc: 'Folder that holds the ticket notes. For the tk command-line tool, link .tickets to it or set TICKETS_DIR.',
		placeholder: DEFAULT_SETTINGS.folder,
	},
	{
		key: 'prefix', kind: 'text', name: 'ID prefix',
		desc: 'New tickets get IDs like tix-a1b2. Letters, digits, underscores and single hyphens.',
		placeholder: DEFAULT_SETTINGS.prefix,
		validate: (v) => (PREFIX_RE.test(v.trim()) ? undefined : 'Use letters, digits, underscores and single hyphens.'),
	},
	{
		key: 'assignee', kind: 'text', name: 'Assignee',
		desc: 'Written to new tickets. Leave empty to leave it out.',
	},
	{
		key: 'type', kind: 'dropdown', name: 'Default type',
		desc: 'Type of new tickets.',
		options: Object.fromEntries(TYPES.map((t) => [t, t])),
	},
	{
		key: 'priority', kind: 'dropdown', name: 'Default priority',
		desc: 'Priority of new tickets. 0 is the highest.',
		options: { 0: '0', 1: '1', 2: '2', 3: '3', 4: '4' },
	},
];

const AUTOMATIC: Def[] = [
	{
		key: 'syncCheckboxes', kind: 'toggle', name: 'Sync checkboxes with ticket status',
		desc: 'Ticking a checkbox that starts with a ticket link closes the ticket, and unticking reopens it. When a ticket closes or reopens, every such checkbox follows.',
	},
	{
		key: 'convertOnMove', kind: 'toggle', name: 'Convert notes moved into the tickets folder',
		desc: 'A note moved into the folder becomes a ticket: it gets ticket frontmatter and an ID as its file name, and links to it keep the title as their text.',
	},
	{
		key: 'titleAliases', kind: 'toggle', name: 'Keep title aliases',
		desc: "Store each ticket's title in its aliases so the quick switcher finds tickets by title.",
	},
];

export class TicketsSettingTab extends PluginSettingTab {
	plugin: TicketsPlugin;

	constructor(app: App, plugin: TicketsPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const toItem = (d: Def): SettingDefinitionItem => {
			const base = { name: d.name, desc: d.desc };
			switch (d.kind) {
				case 'toggle':
					return { ...base, control: { type: 'toggle', key: d.key } };
				case 'dropdown':
					return { ...base, control: { type: 'dropdown', key: d.key, options: d.options ?? {} } };
				case 'folder':
					return { ...base, control: { type: 'folder', key: d.key, placeholder: d.placeholder } };
				case 'text':
					return { ...base, control: { type: 'text', key: d.key, placeholder: d.placeholder, validate: d.validate } };
			}
		};
		return [
			...GENERAL.map(toItem),
			{ type: 'group', heading: 'Automatic changes', items: AUTOMATIC.map(toItem) as never[] },
		];
	}

	getControlValue(key: string): unknown {
		const v = this.plugin.settings[key as Key];
		return key === 'priority' ? String(v) : v;
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		await this.plugin.updateSetting(key as Key, value);
	}

	// Fallback for Obsidian before 1.13, which doesn't call getSettingDefinitions().
	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const add = (d: Def) => {
			const setting = new Setting(containerEl).setName(d.name).setDesc(d.desc);
			const value = this.getControlValue(d.key);
			const save = (v: unknown) => void this.setControlValue(d.key, v);
			if (d.kind === 'toggle') {
				setting.addToggle((t) => t.setValue(Boolean(value)).onChange(save));
			} else if (d.kind === 'dropdown') {
				setting.addDropdown((dd) => dd.addOptions(d.options ?? {}).setValue(String(value)).onChange(save));
			} else {
				setting.addText((t) => {
					t.setPlaceholder(d.placeholder ?? '').setValue(String(value)).onChange((v) => {
						if (!d.validate || !d.validate(v)) save(v);
					});
				});
			}
		};
		GENERAL.forEach(add);
		new Setting(containerEl).setName('Automatic changes').setHeading();
		AUTOMATIC.forEach(add);
	}
}
