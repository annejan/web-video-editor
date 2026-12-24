import { readFileSync } from 'node:fs';
import { expect, test } from './fixture';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };

test('the build says which version it is, and carries the licences of its libraries', async ({ editor, page, baseURL }) => {
  await page.getByRole('menuitem', { name: 'Help' }).or(page.getByRole('button', { name: 'Help', exact: true })).first().click();
  await page.getByRole('menuitem', { name: /^About/ }).click();
  await expect(page.getByRole('dialog')).toContainText(`Version ${version}`);
  await expect(page.locator('meta[name=version]')).toHaveAttribute('content', version);
  expect(editor).toBeTruthy();

  const get = async (name: string) => {
    const response = await page.request.get(`${baseURL}${name}`);
    expect(response.ok(), name).toBe(true);
    return response;
  };
  expect(await (await get('version.json')).json()).toMatchObject({ version });
  const licences = await (await get('licences.txt')).text();
  for (const name of ['mediabunny', 'react', 'react-dom', 'scheduler']) expect(licences).toMatch(new RegExp(`^${name} \\d`, 'm'));
  const manifest = await (await get('manifest.json')).json() as { icons: { src: string }[] };
  for (const { src } of manifest.icons) await get(src);
  await get('social.png');
});
