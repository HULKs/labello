import { describe, expect, it } from 'vitest';
import {
	clampNavigator,
	navigatorKey,
	navigatorMin,
	navigatorWidth,
	readNavigatorShare,
	writeNavigatorShare
} from './navigator-width.js';

function memory(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value),
		removeItem: (key: string) => void values.delete(key),
		values
	};
}

const denied = {
	getItem: () => {
		throw new Error('denied');
	},
	setItem: () => {
		throw new Error('denied');
	},
	removeItem: () => {
		throw new Error('denied');
	}
};

describe('navigator width', () => {
	it('defaults to a narrow list that leaves the image most of the space', () => {
		expect(navigatorWidth(undefined, 1920)).toBe(416);
		expect(navigatorWidth(undefined, 1440)).toBe(346);
		expect(navigatorWidth(undefined, 1024)).toBe(280);
	});

	it('keeps the list between its minimum and half the space', () => {
		expect(clampNavigator(100, 1440)).toBe(navigatorMin);
		expect(clampNavigator(5000, 1440)).toBe(720);
		expect(navigatorWidth(0.5, 1024)).toBe(512);
		expect(navigatorWidth(0.3, 1000)).toBe(300);
	});

	it('reads only a valid share and falls back otherwise', () => {
		expect(readNavigatorShare(memory({ [navigatorKey]: '0.3' }))).toBe(0.3);
		for (const bad of ['', 'wide', '-1', '0', '0.9', 'NaN', 'Infinity']) {
			expect(readNavigatorShare(memory({ [navigatorKey]: bad }))).toBeUndefined();
		}
		expect(readNavigatorShare(memory())).toBeUndefined();
		expect(readNavigatorShare(denied)).toBeUndefined();
		expect(readNavigatorShare(undefined)).toBeUndefined();
	});

	it('writes and clears the share, and tolerates denied storage', () => {
		const storage = memory();
		writeNavigatorShare(0.25, storage);
		expect(storage.values.get(navigatorKey)).toBe('0.2500');
		writeNavigatorShare(undefined, storage);
		expect(storage.values.has(navigatorKey)).toBe(false);
		expect(() => writeNavigatorShare(0.25, denied)).not.toThrow();
	});
});
