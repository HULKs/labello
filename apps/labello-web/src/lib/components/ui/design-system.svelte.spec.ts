import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { ActionRegistry } from '#lib/actions/registry.svelte.js';
import type { CompletionCell } from '#lib/design/completion.js';
import { createRendererPalette } from '#lib/design/palette.js';
import { Feedback } from '#lib/feedback/feedback.svelte.js';
import { ui } from '#lib/strings/en.js';
import ActionButton from '#lib/components/actions/ActionButton.svelte';
import ActionMenu from '#lib/components/actions/ActionMenu.svelte';
import CommandSearch from '#lib/components/actions/CommandSearch.svelte';
import BarHarness from '#lib/test/BarHarness.svelte';
import DrawerHarness from '#lib/test/DrawerHarness.svelte';
import FeedbackHarness from '#lib/test/FeedbackHarness.svelte';
import FieldHarness from '#lib/test/FieldHarness.svelte';
import WithActions from '#lib/test/WithActions.svelte';
import { ClassChip } from './class-chip/index.js';
import { CompletionGrid } from './completion-grid/index.js';
import { ConfirmDialog } from './dialog/index.js';
import { Segmented } from './segmented/index.js';
import { DataTable, type Column } from './table/index.js';
import { Touchline } from './touchline/index.js';

const tick = () => new Promise((done) => setTimeout(done, 30));

function registryWith(
	entries: Record<string, { enabled?: boolean; reason?: string }> = {},
	ran: string[] = []
) {
	const registry = new ActionRegistry({ apple: false });
	for (const [id, entry] of Object.entries(entries)) {
		registry.register(id as never, {
			run: () => ran.push(id),
			enabled: () => entry.enabled ?? true,
			disabledReason: () => entry.reason
		});
	}
	return { registry, ran };
}

describe('action button', () => {
	it('takes its name, shortcut and description from the catalogue', async () => {
		const { registry, ran } = registryWith({ undo: {} });
		await render(WithActions, { component: ActionButton, inner: { id: 'undo' }, registry });
		const button = page.getByRole('button', { name: 'Undo' });
		await expect.element(button).toHaveAttribute('aria-keyshortcuts', 'Control+Z');
		await expect.element(button).toHaveAccessibleDescription('Shortcut: Ctrl+Z');
		await expect.element(button).toHaveAttribute('aria-disabled', 'false');
		await button.click();
		expect(ran).toEqual(['undo']);
	});

	it('stays focusable when unavailable and says why', async () => {
		const { registry, ran } = registryWith({ redo: { enabled: false, reason: 'Nothing to redo' } });
		await render(WithActions, { component: ActionButton, inner: { id: 'redo' }, registry });
		const button = page.getByRole('button', { name: 'Redo' });
		await expect.element(button).toHaveAttribute('aria-disabled', 'true');
		await expect
			.element(button)
			.toHaveAccessibleDescription('Nothing to redo Shortcut: Ctrl+Shift+Z');
		await button.click({ force: true });
		expect(ran).toEqual([]);
	});

	it('keeps the decision label while busy and refuses a second press', async () => {
		const { registry, ran } = registryWith({ confirmAndNext: {} });
		await render(WithActions, {
			component: ActionButton,
			inner: { id: 'confirmAndNext', variant: 'primary', size: 'decision', busy: true },
			registry
		});
		const button = page.getByRole('button', { name: 'Confirm & next' });
		await expect.element(button).toHaveAttribute('aria-busy', 'true');
		await expect.element(button).toHaveAttribute('aria-disabled', 'true');
		await button.click({ force: true });
		expect(ran).toEqual([]);
	});

	it('ignores a held Enter on the focused decision until it is released', async () => {
		const { registry, ran } = registryWith({ confirmAndNext: {} });
		await render(WithActions, {
			component: ActionButton,
			inner: { id: 'confirmAndNext', variant: 'primary', size: 'decision' },
			registry
		});
		const button = page.getByRole('button', { name: 'Confirm & next' });
		await userEvent.tab();
		await expect.element(button).toHaveFocus();
		await userEvent.keyboard('{Enter>3}');
		expect(ran).toEqual(['confirmAndNext']);
		await userEvent.keyboard('{/Enter}');
		await userEvent.keyboard('{Enter}');
		expect(ran).toEqual(['confirmAndNext', 'confirmAndNext']);
	});

	it('keeps the same focused button when its label collapses to the icon', async () => {
		const { registry } = registryWith({ fit: {} });
		const view = await render(WithActions, {
			component: ActionButton,
			inner: { id: 'fit' },
			registry
		});
		const button = page.getByRole('button', { name: 'Fit' });
		await userEvent.tab();
		await expect.element(button).toHaveFocus();
		const element = button.element();
		await view.rerender({
			component: ActionButton,
			inner: { id: 'fit', iconOnly: true },
			registry
		});
		await expect.element(button).toHaveAttribute('aria-label', 'Fit');
		expect(document.activeElement).toBe(element);
	});

	it('names an icon-only button and shows the shortcut in its tooltip on focus', async () => {
		const { registry } = registryWith({ fit: {} });
		await render(WithActions, {
			component: ActionButton,
			inner: { id: 'fit', iconOnly: true },
			registry
		});
		const button = page.getByRole('button', { name: 'Fit' });
		await userEvent.tab();
		await expect.element(button).toHaveFocus();
		await expect.element(page.getByRole('tooltip')).toHaveTextContent('Fit (0)');
	});
});

describe('segmented control', () => {
	it('is a labelled radio group that arrow keys move through', async () => {
		let chosen = '';
		await render(Segmented, {
			label: 'Pass',
			value: 'objects',
			options: [
				{ value: 'objects', label: 'Objects' },
				{ value: 'overview', label: 'Overview' }
			],
			onValueChange: (value: string) => (chosen = value)
		});
		const group = page.getByRole('radiogroup', { name: 'Pass' });
		await expect.element(group).toBeVisible();
		await expect.element(page.getByRole('radio', { name: 'Objects' })).toBeChecked();
		await userEvent.tab();
		await userEvent.keyboard('{ArrowRight}');
		await expect.element(page.getByRole('radio', { name: 'Overview' })).toBeChecked();
		await expect.element(page.getByRole('radio', { name: 'Overview' })).toHaveFocus();
		expect(chosen).toBe('overview');
	});
});

describe('More menu', () => {
	it('lists catalogue actions with shortcuts, destructive last, and runs the choice', async () => {
		const { registry, ran } = registryWith({
			deleteObject: {},
			save: {},
			redo: { enabled: false }
		});
		await render(WithActions, {
			component: ActionMenu,
			inner: { ids: ['deleteObject', 'save', 'redo', 'undo'] },
			registry
		});
		const trigger = page.getByRole('button', { name: 'More' });
		await trigger.click();
		const items = page.getByRole('menuitem');
		await expect.element(items.nth(0)).toHaveTextContent('Save Ctrl+S');
		await expect.element(items.nth(1)).toHaveAttribute('aria-disabled', 'true');
		await expect.element(items.nth(2)).toHaveTextContent('Delete Delete');
		expect(items.elements()).toHaveLength(3);
		await expect.element(page.getByRole('separator')).toBeInTheDocument();
		await page.getByRole('menuitem', { name: 'Save' }).click();
		expect(ran).toEqual(['save']);
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
		await expect.element(trigger).toHaveFocus();
	});
});

describe('command search', () => {
	it('opens from its shortcut anywhere, filters by name and runs the action', async () => {
		const { registry, ran } = registryWith({
			skip: {},
			fit: {},
			redo: { enabled: false, reason: 'Nothing to redo' }
		});
		await render(WithActions, { component: CommandSearch, inner: {}, registry });
		await userEvent.keyboard('{Control>}k{/Control}');
		const dialog = page.getByRole('dialog', { name: 'Search actions' });
		await expect.element(dialog).toBeVisible();
		await expect
			.element(page.getByRole('option', { name: /Redo/ }))
			.toMatchTextContent(/Nothing to redo/);
		await userEvent.keyboard('fit');
		await expect.element(page.getByRole('option', { name: /Skip/ })).not.toBeInTheDocument();
		await userEvent.keyboard('{Enter}');
		await expect.element(dialog).not.toBeInTheDocument();
		await tick();
		expect(ran).toEqual(['fit']);
	});

	it('finds an action by its shortcut', async () => {
		const { registry } = registryWith({ skip: {}, fit: {} });
		await render(WithActions, { component: CommandSearch, inner: { open: true }, registry });
		// The dialog focuses its input after mounting; type only once it has.
		const input = page.getByRole('combobox', { name: 'Search actions' });
		await expect.element(input).toHaveFocus();
		await userEvent.keyboard('x');
		await expect.element(input).toHaveValue('x');
		await expect.element(page.getByRole('option', { name: /Skip/ })).toBeVisible();
		await expect.element(page.getByRole('option', { name: /Fit/ })).not.toBeInTheDocument();
	});
});

describe('dialogs and drawers', () => {
	it('asks a question, focuses the least destructive action and closes on Escape', async () => {
		let confirmed = false;
		await render(ConfirmDialog, {
			open: true,
			title: 'Discard your changes to this image?',
			description: 'This can’t be undone.',
			confirmLabel: 'Discard changes',
			cancelLabel: 'Keep editing',
			onConfirm: () => (confirmed = true)
		});
		const dialog = page.getByRole('dialog', { name: 'Discard your changes to this image?' });
		await expect.element(dialog).toHaveAccessibleDescription('This can’t be undone.');
		await expect.element(page.getByRole('button', { name: 'Keep editing' })).toHaveFocus();
		await userEvent.keyboard('{Escape}');
		await expect.element(dialog).not.toBeInTheDocument();
		expect(confirmed).toBe(false);
	});

	it('closes a drawer with its own toggle key and returns focus to the toggle', async () => {
		await render(WithActions, { component: DrawerHarness, inner: {} });
		const toggle = page.getByRole('button', { name: 'Workflow panel' });
		await toggle.click();
		const drawer = page.getByRole('dialog', { name: 'Workflow panel' });
		await expect.element(drawer).toBeVisible();
		// Typing in the drawer stays typing; the toggle key closes it from elsewhere in it.
		await page.getByRole('textbox', { name: 'Filter workflows' }).click();
		await userEvent.keyboard('w');
		await expect.element(drawer).toBeVisible();
		await page.getByRole('button', { name: ui.close }).hover();
		(document.querySelector('[role="dialog"]') as HTMLElement).focus();
		await userEvent.keyboard('w');
		await expect.element(drawer).not.toBeInTheDocument();
		await expect.element(toggle).toHaveFocus();
		await userEvent.keyboard('w');
		await expect.element(drawer).toBeVisible();
		await userEvent.keyboard('{Escape}');
		await expect.element(drawer).not.toBeInTheDocument();
		await expect.element(toggle).toHaveFocus();
	});
});

describe('action bar overflow', () => {
	const items = [
		{ id: 'previous' as const },
		{ id: 'skip' as const },
		{ id: 'undo' as const },
		{ id: 'fit' as const },
		{ id: 'openTutorial' as const }
	];

	it('keeps everything inline when there is room', async () => {
		const { registry } = registryWith({
			previous: {},
			skip: {},
			undo: {},
			fit: {},
			openTutorial: {}
		});
		await render(WithActions, { component: BarHarness, inner: { width: 900, items }, registry });
		await expect.element(page.getByRole('toolbar', { name: 'Image actions' })).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Instructions' })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: ui.moreActions }))
			.not.toBeInTheDocument();
	});

	it('moves low-priority actions into More, keeps pinned ones and transfers focus', async () => {
		const { registry } = registryWith({
			previous: {},
			skip: {},
			undo: {},
			fit: {},
			openTutorial: {}
		});
		const screen = await render(WithActions, {
			component: BarHarness,
			inner: { width: 900, items },
			registry
		});
		const tutorial = page.getByRole('button', { name: 'Instructions' });
		await tutorial.click();
		await expect.element(tutorial).toHaveFocus();
		await screen.rerender({ component: BarHarness, inner: { width: 260, items }, registry });
		const more = page.getByRole('button', { name: ui.moreActions });
		await expect.element(more).toHaveFocus();
		await expect.element(page.getByRole('button', { name: 'Fit' })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Instructions' }))
			.not.toBeInTheDocument();
		await more.click();
		await expect.element(page.getByRole('menuitem', { name: 'Instructions' })).toBeVisible();
	});
});

describe('forms', () => {
	it('connects the label, help and error to the control', async () => {
		await render(FieldHarness, { error: 'Enter a class name.' });
		const input = page.getByRole('textbox', { name: 'Class name' });
		await expect.element(input).toHaveAttribute('aria-invalid', 'true');
		await expect.element(input).toBeRequired();
		await expect
			.element(input)
			.toHaveAccessibleDescription('Shown to annotators. Enter a class name.');
	});

	it('announces an error introduced while editing once and keeps focus', async () => {
		const feedback = new Feedback();
		const messages: string[] = [];
		const announce = feedback.announce.bind(feedback);
		feedback.announce = (message, urgency) => {
			messages.push(message);
			announce(message, urgency);
		};
		await render(FieldHarness, { feedback, validate: true });
		const input = page.getByRole('textbox', { name: 'Class name' });
		await input.click();
		await userEvent.keyboard('{Control>}a{/Control}{Backspace}');
		await expect.element(input).toHaveAttribute('aria-invalid', 'true');
		await expect.element(input).toHaveFocus();
		await expect
			.element(page.getByTestId('live-polite'))
			.toHaveTextContent('Class name: Enter a class name.');
		await expect
			.element(input)
			.toHaveAccessibleDescription('Shown to annotators. Enter a class name.');
		// Still empty after more edits: the same error is not announced again.
		await userEvent.keyboard('  ');
		await expect.element(input).toHaveValue('  ');
		expect(messages).toEqual(['Class name: Enter a class name.']);
		await userEvent.keyboard('R');
		await expect.element(input).not.toHaveAttribute('aria-invalid');
		expect(messages).toEqual(['Class name: Enter a class name.']);
	});

	it('describes a warning without marking the field invalid', async () => {
		await render(FieldHarness, { warning: 'This looks like a typo of Robot.' });
		const input = page.getByRole('textbox', { name: 'Class name' });
		await expect.element(input).not.toHaveAttribute('aria-invalid');
		await expect
			.element(input)
			.toHaveAccessibleDescription('Shown to annotators. This looks like a typo of Robot.');
	});
});

describe('table', () => {
	const rows = [
		{ name: 'Ball boxes', left: 31 },
		{ name: 'Robot boxes', left: 22 },
		{ name: 'Goal post boxes', left: 9 }
	];
	type Row = (typeof rows)[number];
	// DataTable is generic over its rows; render() cannot infer that from props.
	const columns = [
		{
			key: 'name',
			label: 'Workflow',
			value: (row: Row) => row.name,
			sortable: true
		},
		{
			key: 'left',
			label: 'Images left',
			value: (row: Row) => row.left,
			align: 'end' as const,
			sortable: true
		}
	] as unknown as Column<unknown>[];
	const rowKey = (row: unknown) => (row as Row).name;

	it('has a caption, links rows and sorts with aria-sort on the header', async () => {
		await page.viewport(1024, 768);
		await render(DataTable, {
			caption: 'Workflows',
			columns,
			rows,
			rowKey,
			rowHref: () => '#row'
		});
		const table = page.getByRole('table', { name: 'Workflows' });
		await expect.element(table).toBeVisible();
		await expect.element(table.getByRole('link', { name: 'Ball boxes' })).toBeVisible();
		const header = table.getByRole('columnheader', { name: 'Images left' });
		await expect.element(header).toHaveAttribute('aria-sort', 'none');
		await header.getByRole('button').click();
		await expect.element(header).toHaveAttribute('aria-sort', 'ascending');
		await expect.element(table.getByRole('row').nth(1)).toMatchTextContent(/Goal post boxes/);
		await header.getByRole('button').click();
		await expect.element(header).toHaveAttribute('aria-sort', 'descending');
		await expect.element(table.getByRole('row').nth(1)).toMatchTextContent(/Ball boxes/);
	});

	it('becomes a list of two-line rows on Compact', async () => {
		await page.viewport(390, 844);
		await render(DataTable, {
			caption: 'Workflows',
			columns,
			rows,
			rowKey,
			rowHref: () => '#row'
		});
		await expect.element(page.getByRole('table')).not.toBeInTheDocument();
		const list = page.getByRole('region', { name: 'Workflows' });
		await expect.element(list.getByRole('listitem')).toHaveLength(3);
		await expect.element(list.getByRole('link', { name: 'Robot boxes' })).toBeVisible();
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
	});

	it('offers the same sort keys and directions on Compact', async () => {
		await page.viewport(390, 844);
		await render(DataTable, { caption: 'Workflows', columns, rows, rowKey });
		const list = page.getByRole('region', { name: 'Workflows' });
		const sortBy = list.getByRole('combobox', { name: 'Sort by' });
		await expect.element(sortBy).toHaveValue('');
		await expect.element(sortBy.getByRole('option')).toHaveLength(5); // Not sorted, then two directions per sortable column
		await sortBy.selectOptions('Images left, lowest first');
		await expect.element(list.getByRole('listitem').first()).toMatchTextContent(/Goal post boxes/);
		await sortBy.selectOptions('Workflow, Z to A');
		await expect.element(list.getByRole('listitem').first()).toMatchTextContent(/Robot boxes/);
		await expect.element(sortBy).toHaveValue('name:descending');
	});
});

describe('progress', () => {
	it('is one touchline button that opens the counts and a link to progress', async () => {
		await render(Touchline, {
			counts: {
				indexed: 240,
				unknown: 0,
				unconfigured: 0,
				done0: 94,
				done1: 58,
				done2: 40,
				done3: 30,
				out: 18
			},
			progressHref: '#progress',
			updating: true
		});
		const rail = page.getByRole('button', {
			name: 'Dataset progress: 94 of 240 images fully labeled. Updating image counts. Open details'
		});
		await rail.click();
		await expect.element(page.getByRole('heading', { name: 'Dataset progress' })).toBeVisible();
		await expect.element(page.getByText('One workflow left')).toBeVisible();
		await expect.element(page.getByRole('status')).toHaveTextContent(ui.progress.updating);
		await expect
			.element(page.getByRole('link', { name: 'Open progress' }))
			.toHaveAttribute('href', '#progress');
	});

	it('identifies the previous count when a scan failed', async () => {
		await render(Touchline, {
			counts: {
				indexed: 1,
				done0: 1,
				done1: 0,
				done2: 0,
				done3: 0,
				out: 0,
				unknown: 0,
				unconfigured: 0
			},
			progressHref: '#progress',
			unavailable: true
		});
		const rail = page.getByRole('button', { name: /Image counts are out of date/ });
		await rail.click();
		await expect
			.element(page.getByRole('status'))
			.toHaveTextContent('Image counts are out of date');
	});

	it.each([
		{ done0: 1, unknown: 1, unconfigured: 0, text: 'History unreadable' },
		{ done0: 0, unknown: 0, unconfigured: 2, text: 'No enabled workflow' }
	])(
		'retains the indexed total when the rail includes $text',
		async ({ done0, unknown, unconfigured, text }) => {
			await render(Touchline, {
				counts: { indexed: 2, done0, done1: 0, done2: 0, done3: 0, out: 0, unknown, unconfigured },
				progressHref: '#progress'
			});
			const rail = page.getByTestId('touchline');
			const summary = `${done0} of 2 images fully labeled`;
			await expect.element(rail).toHaveAccessibleName(`Dataset progress: ${summary}. Open details`);
			const element = rail.element();
			const done = element.querySelector('[data-segment="done0"]');
			if (done0) {
				if (!done) throw new Error('Missing completion segment');
				expect(
					done.getBoundingClientRect().width / element.getBoundingClientRect().width
				).toBeCloseTo(0.5, 1);
			} else {
				expect(done).toBeNull();
			}
			await rail.click();
			await expect.element(page.getByText(summary, { exact: true })).toBeVisible();
			await expect.element(page.getByText(text, { exact: true })).toBeVisible();
		}
	);

	it('names each grid cell, moves with arrow keys and opens with Enter', async () => {
		const opened: CompletionCell[] = [];
		const images = Array.from({ length: 45 }, (_, index) => ({
			id: `i${index}`,
			label: String(index + 1).padStart(4, '0'),
			left: (index % 4) as 0 | 1 | 2 | 3,
			reviewOnly: index === 21,
			detail: index === 21 ? 'Robot pose needs review' : undefined
		}));
		await render(CompletionGrid, {
			images,
			columns: 20,
			onOpen: (cell: CompletionCell) => opened.push(cell)
		});
		const grid = page.getByRole('grid', { name: ui.grid.label });
		await expect.element(grid).toHaveAttribute('aria-rowcount', '3');
		await userEvent.tab();
		await expect
			.element(page.getByRole('gridcell', { name: 'Image 0001: fully labeled' }))
			.toHaveFocus();
		await userEvent.keyboard('{ArrowDown}{ArrowRight}');
		const cell = page.getByRole('gridcell', {
			name: 'Image 0022: one workflow left, Robot pose needs review'
		});
		await expect.element(cell).toHaveFocus();
		await expect.element(cell).toHaveAttribute('data-review', 'true');
		await userEvent.keyboard('{End}');
		await expect.element(page.getByRole('gridcell', { name: /^Image 0040/ })).toHaveFocus();
		await userEvent.keyboard('{Enter}');
		expect(opened.map((entry) => entry.first.label)).toEqual(['0040']);
	});

	it('names a bucket by its range', async () => {
		const images = Array.from({ length: 2401 }, (_, index) => ({
			id: `i${index}`,
			label: String(index + 1).padStart(4, '0'),
			left: 0 as const
		}));
		await render(CompletionGrid, { images, onOpen: () => {} });
		await expect
			.element(page.getByRole('gridcell', { name: 'Images 0001 to 0002: fully labeled' }))
			.toBeInTheDocument();
	});
});

describe('class chip', () => {
	it('shows the glyph in the class colour and the name in ink', async () => {
		const palette = createRendererPalette([
			{ id: 'ball', name: 'Ball' },
			{ id: 'robot', name: 'Robot' }
		]);
		await render(ClassChip, { entry: palette.classes[1]! });
		const chip = page.getByText('Robot');
		await expect.element(chip).toBeVisible();
		const glyph = document.querySelector('[data-glyph]');
		expect(glyph?.getAttribute('data-glyph')).toBe('square');
		expect(glyph?.querySelector('path')?.getAttribute('fill')).toBe('#ff5fd2');
		expect(getComputedStyle(chip.element()).color).toBe('rgb(236, 236, 238)');
	});
});

describe('feedback', () => {
	it('announces toasts politely without taking focus and dismisses through the action', async () => {
		const feedback = new Feedback();
		await render(FeedbackHarness, { feedback });
		const keep = page.getByRole('button', { name: 'Keep focus here' });
		await keep.click();
		let discarded = false;
		feedback.toast('Restored unsaved changes', {
			action: { label: 'Discard', run: () => (discarded = true) }
		});
		await expect
			.element(page.getByTestId('live-polite'))
			.toHaveTextContent('Restored unsaved changes');
		await expect.element(keep).toHaveFocus();
		await page.getByRole('button', { name: 'Discard' }).click();
		expect(discarded).toBe(true);
		await expect
			.element(page.getByText('Restored unsaved changes', { exact: true }).nth(1))
			.not.toBeInTheDocument();
	});

	it('sends errors to the assertive region and keeps them until dismissed', async () => {
		const feedback = new Feedback();
		await render(FeedbackHarness, { feedback });
		feedback.toast('Couldn’t save to the server.', { tone: 'error' });
		await expect.element(page.getByRole('alert')).toHaveTextContent('Couldn’t save to the server.');
		expect(feedback.toasts).toHaveLength(1);
		await page.getByRole('button', { name: ui.dismiss }).click();
		expect(feedback.toasts).toHaveLength(0);
	});

	it('retires old messages, re-announcements, actions and delayed senders at a session boundary', async () => {
		const feedback = new Feedback();
		await render(FeedbackHarness, { feedback });
		const old = feedback.sender();
		let ran = false;
		old.toast('Private status', { action: { label: 'Undo', run: () => (ran = true) } });
		old.toast('Private error', { tone: 'error' });
		await expect.element(page.getByRole('button', { name: 'Undo' })).toBeVisible();
		const action = feedback.toasts[0]!.action!;
		old.announce('Private status');
		feedback.reset();
		action.run();
		await tick();
		old.announce('Late announcement', 'assertive');
		old.toast('Late status');
		expect(ran).toBe(false);
		expect(feedback.toasts).toEqual([]);
		expect(feedback.polite).toBe('');
		expect(feedback.assertive).toBe('');
		await expect.element(page.getByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
		feedback.sender().announce('Current status');
		await expect.element(page.getByTestId('live-polite')).toHaveTextContent('Current status');
	});

	it('repeats an identical announcement', async () => {
		const feedback = new Feedback();
		feedback.announce('Saved on this device');
		feedback.announce('Saved on this device');
		expect(feedback.polite).toBe('');
		await tick();
		expect(feedback.polite).toBe('Saved on this device');
	});
});
