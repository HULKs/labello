import { expect, it } from 'vitest';
import { progressSample } from './stats-world.js';

it('keeps the documented progress invariant in the scenario world', () => {
	for (const images of [96, 240, 1_204]) {
		const sample = progressSample({ datasetId: 'x', name: 'X', images });
		const histogram = sample.remainingHistogram.reduce((sum, count) => sum + count, 0);
		expect(histogram + sample.outsideFullCoverage + sample.unknownImages).toBe(images);
		const oneLeft = Object.values(sample.lastBlockers).reduce(
			(sum, row) => sum + row.needsLabeling + row.needsReview + row.preparation + row.repair,
			0
		);
		expect(oneLeft).toBe(sample.remainingHistogram[1]);
	}
	const robots = progressSample({ datasetId: 'robots', name: 'Robot boxes', images: 96 });
	expect([robots.completeImages, ...robots.remainingHistogram.slice(1)]).toMatchInlineSnapshot(`
		[
		  14,
		  25,
		  27,
		  28,
		]
	`);
	expect(robots.lastBlockers).toMatchInlineSnapshot(`
		{
		  "bounding_box:ball": {
		    "needsLabeling": 25,
		    "needsReview": 0,
		    "preparation": 0,
		    "repair": 0,
		  },
		}
	`);
});
