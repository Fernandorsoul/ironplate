import { expect, test } from '@playwright/test';

for (const viewport of [{ width: 375, height: 812 }, { width: 1280, height: 800 }]) {
  test(`shows the beta sample and feedback before registration at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');

    await expect(page.getByRole('heading', { name: 'Cardápio de exemplo' })).toBeInViewport();
    for (const meal of ['Café da manhã', 'Almoço', 'Lanche', 'Jantar']) {
      await expect(page.getByText(meal, { exact: true })).toBeVisible();
    }
    await expect(page.getByText(/feijão \(100 g\)/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Crie sua conta' })).toHaveCount(0);

    const feedbackLink = page.getByRole('link', { name: 'Enviar feedback no GitHub' });
    await expect(feedbackLink).toHaveAttribute('href', /^https:\/\/github\.com\/Fernandorsoul\/ironplate\/issues\/new\?/);
    await expect(page.getByText(/O relato é público/)).toBeVisible();

    await page.getByRole('button', { name: 'Testar o beta' }).first().click();
    await expect(page.getByRole('heading', { name: 'Crie sua conta' })).toBeVisible();
    await page.getByRole('button', { name: 'Fechar cadastro' }).click();
    await expect(page.getByRole('heading', { name: 'Cardápio de exemplo' })).toBeVisible();

    await page.route('https://github.com/Fernandorsoul/ironplate/issues/new?*', route =>
      route.fulfill({ contentType: 'text/plain', body: 'Feedback do beta' }),
    );
    await feedbackLink.click();
    await expect(page).toHaveURL(/\/ironplate\/issues\/new\?title=%5BBeta%5D/);
  });
}
