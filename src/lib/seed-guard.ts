export function assertSeedable(existingRows: number, argv: string[]): void {
  if (existingRows > 0 && !argv.includes("--force")) {
    throw new Error(
      `Refusing to seed: the database already has ${existingRows} profile rows and seeding wipes them. Re-run with --force (npx prisma db seed -- --force) to proceed.`,
    )
  }
}
