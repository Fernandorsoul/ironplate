import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('reuses the registration name and opens the first meal plan after saving', async ({ page }) => {
  const account = {
    id: 'onboarding-user',
    name: 'Ana Teste',
    email: 'ana@example.com',
    accessToken: 'test-session',
  };
  const code = 'a'.repeat(32);
  await page.route('**/api/users/create', async route => {
    if (route.request().method() === 'PUT') {
      expect(route.request().postDataJSON()).toEqual({ email: account.email });
      await route.fulfill({ status: 202, json: { success: true } });
      return;
    }
    expect(route.request().postDataJSON()).toMatchObject({
      code,
      name: account.name,
      email: account.email,
    });
    await route.fulfill({ status: 201, json: account });
  });

  const savedProfiles: unknown[] = [];
  await page.route('**/api/users/update', async route => {
    expect(route.request().method()).toBe('PUT');
    savedProfiles.push(route.request().postDataJSON());
    if (savedProfiles.length === 1) {
      await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
      return;
    }
    await route.fulfill({ status: 200, json: { success: true } });
  });

  await page.goto('/');
  page.on('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: /Começar agora/ }).first().click();
  await page.getByLabel('Nome completo').fill(account.name);
  await page.getByLabel('Email de cadastro').fill(account.email);
  await page.getByLabel('Senha de cadastro').fill('SenhaTeste123');
  await page.getByLabel('Confirmar senha', { exact: true }).fill('SenhaTeste123');
  await page.getByRole('checkbox', { name: 'Aceitar Política de Privacidade' }).click();
  await page.getByRole('button', { name: /Criar conta/ }).click();
  await page.getByLabel('Código de confirmação').fill(code);
  await page.getByRole('button', { name: 'Confirmar cadastro' }).click();

  await expect(page.getByText('Seus dados', { exact: true })).toBeVisible();
  await expect(page.getByPlaceholder('Seu nome')).toHaveCount(0);
  await page.getByPlaceholder('Idade').fill('29');
  await page.getByPlaceholder('Peso (kg)').fill('72,5');
  await page.getByPlaceholder('Altura (cm)').fill('175');
  await page.getByRole('button', { name: 'Próximo' }).click();
  await page.getByRole('button', { name: 'Próximo' }).click();

  const finish = page.getByRole('button', { name: 'Montar meu primeiro plano' });
  await finish.click();
  await expect(page.getByRole('alert')).toHaveText('Não foi possível salvar seu perfil. Tente novamente.');
  await expect(page.getByText('Seu objetivo', { exact: true })).toBeVisible();
  await expect(page.getByText('Gerar 3 Opções de Cardápio')).toHaveCount(0);
  await finish.click();

  const mealPlan = page.getByText('Gerar 3 Opções de Cardápio');
  await expect(mealPlan).toBeVisible();
  expect(savedProfiles).toHaveLength(2);
  expect(savedProfiles[0]).toMatchObject({
    userId: account.id,
    fields: { name: account.name, age: 29, weight: 72.5, height: 175 },
  });
  expect(savedProfiles[1]).toEqual(savedProfiles[0]);

  await mealPlan.click();
  await expect(page.getByText('Opções Geradas', { exact: true })).toBeVisible();
});
