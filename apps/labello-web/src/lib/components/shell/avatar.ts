// Admit still PNG and JPEG frames only after checking their declared dimensions.
// GitHub supplies the image, never an arbitrary URL from presence metadata.
export function avatarType(bytes: Uint8Array): string | undefined {
	const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const fits = (width: number, height: number) =>
		width > 0 && width <= 256 && height > 0 && height <= 256;
	if (
		bytes.length >= 24 &&
		data.getUint32(0) === 0x89504e47 &&
		data.getUint32(4) === 0x0d0a1a0a &&
		data.getUint32(12) === 0x49484452
	) {
		return fits(data.getUint32(16), data.getUint32(20)) ? 'image/png' : undefined;
	}
	if (bytes.length < 4 || data.getUint16(0) !== 0xffd8) return;
	for (let i = 2; i + 4 <= bytes.length;) {
		if (bytes[i] !== 255) return;
		const marker = bytes[i + 1];
		if (marker === 255) {
			i++;
			continue;
		}
		const size = data.getUint16(i + 2);
		if (size < 2 || i + 2 + size > bytes.length) return;
		if (marker === 0xc0 || marker === 0xc2 || marker === 0xc1)
			return size >= 8 && fits(data.getUint16(i + 7), data.getUint16(i + 5))
				? 'image/jpeg'
				: undefined;
		if (marker === 0xda || marker === 0xd9) return;
		i += size + 2;
	}
}

export function validAvatarId(id?: string | null): id is string {
	return !!id && /^[1-9][0-9]{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n;
}

export async function avatar(id: string, signal: AbortSignal): Promise<Blob | null> {
	if (!validAvatarId(id)) return null;
	const limit = 256 * 1024;
	try {
		const response = await fetch('https://avatars.githubusercontent.com/u/' + id + '?s=96', {
			credentials: 'omit',
			referrerPolicy: 'no-referrer',
			redirect: 'error',
			signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])
		});
		const reader = response.body?.getReader();
		if (!reader) return null;
		if (!response.ok || Number(response.headers.get('content-length')) > limit) {
			await reader.cancel();
			return null;
		}
		const buffer = new Uint8Array(limit);
		let used = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (used + value.byteLength > limit) {
				await reader.cancel();
				return null;
			}
			buffer.set(value, used);
			used += value.byteLength;
		}
		const bytes = buffer.subarray(0, used);
		const type = avatarType(bytes);
		return type ? new Blob([bytes], { type }) : null;
	} catch {
		return null;
	}
}
