import { expect, type Page } from '@playwright/test';
import { ok, png, taskId } from './seed';

/**
 * Creates a dataset with one bounding-box workflow and uploads `count`
 * generated frames of distinct sizes (so distinct hashes) through the current
 * administration routes. Returns the image IDs.
 */
export async function seedDataset(page: Page, datasetId: string, count = 3): Promise<string[]> {
	await ok(page, 'POST', '/datasets', {
		json: { datasetId, name: `Live ${datasetId}`, adminUserId: 'admin' }
	});
	const metadata = (await ok(page, 'GET', `/datasets/${datasetId}/admin`)) as Record<
		string,
		unknown
	>;
	await ok(page, 'PUT', `/datasets/${datasetId}/admin`, {
		json: {
			...metadata,
			labelClasses: [{ classId: 'ball', name: 'Ball', color: '#FF9A2E', description: null }],
			tasks: [
				{
					taskId,
					name: 'Ball boxes',
					annotationType: 'bounding_box',
					classIds: ['ball'],
					instructions: { title: 'Box every ball', exampleText: '', exampleImages: [] },
					skeleton: null,
					review: { workflow: 'approval', allowReviewerCorrections: false },
					prelabelConfigIds: [],
					enabled: true
				}
			]
		}
	});
	for (let index = 0; index < count; index += 1) {
		await ok(page, 'POST', `/datasets/${datasetId}/uploads?root=uploads/e2e&ingest=true`, {
			file: {
				field: 'files',
				name: `frame_${String(index + 1).padStart(4, '0')}.png`,
				type: 'image/png',
				base64: png(16 + index, 12).toString('base64')
			}
		});
	}
	const images = (await ok(page, 'GET', `/datasets/${datasetId}/images?pageSize=100`)) as {
		items: { image: { imageId: string } }[];
	};
	expect(images.items).toHaveLength(count);
	return images.items.map((item) => item.image.imageId);
}

/** Records one human ball box on an image through the admin event route. */
export async function seedBox(
	page: Page,
	datasetId: string,
	imageId: string,
	annotationId: string,
	{ workflow = taskId, classId = 'ball', x = 0.25 } = {}
) {
	const now = new Date().toISOString();
	await ok(page, 'POST', `/datasets/${datasetId}/images/${imageId}/admin/events`, {
		json: {
			payload: {
				kind: 'annotation_version_created',
				annotation: {
					annotationId,
					version: 1,
					taskId: workflow,
					classId,
					type: 'bounding_box',
					source: { source: 'human' },
					geometry: {
						type: 'bounding_box',
						geometry: { x, y: 0.25, width: 0.5, height: 0.5 }
					},
					authorUserId: 'admin',
					createdAt: now,
					updatedAt: now,
					deleted: false
				},
				previous_version: null,
				reason: null
			}
		}
	});
}
