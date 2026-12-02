import { describe, expect, it } from 'vitest';
import { isPublicAddress } from '@/server/pdfs/fetch';

describe("fetching a PDF's link", () => {
  it('goes only to public addresses, never into our own network', () => {
    for (const address of ['151.101.1.1', '128.84.21.199', '2606:4700::6810:84e5']) {
      expect(isPublicAddress(address)).toBe(true);
    }
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.17.0.2',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      'not an address',
    ]) {
      expect(isPublicAddress(address)).toBe(false);
    }
  });
});
