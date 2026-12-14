// A classic script so the browser applies the preference before it paints the SPA.
(() => {
	const key = 'labello.theme';
	const choices = {
		graphite: 'Graphite (dark)',
		'touchline-plum': 'Touchline plum (dark)',
		ember: 'Ember (dark)',
		tidewater: 'Tidewater (dark)',
		floodlight: 'Floodlight (dark)',
		paper: 'Paper (light)',
		porcelain: 'Porcelain (light)'
	};

	/** @param {string | null} value */
	function apply(value) {
		const id = value && Object.hasOwn(choices, value) ? value : 'graphite';
		document.documentElement.dataset.theme = id;
		return id;
	}

	function restore() {
		try {
			apply(localStorage.getItem(key));
		} catch {
			apply(null);
		}
	}

	window.labelloTheme = {
		choices,
		current: () => document.documentElement.dataset.theme ?? 'graphite',
		select(value) {
			const id = apply(value);
			try {
				localStorage.setItem(key, id);
				return id;
			} catch {
				return apply(null);
			}
		}
	};
	restore();
	window.addEventListener('storage', (event) => {
		if (event.key === key || event.key === null) restore();
	});
})();
