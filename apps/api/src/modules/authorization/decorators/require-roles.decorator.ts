import { SetMetadata } from '@nestjs/common';

export const REQUIRE_ROLES_KEY = 'requireRoles';
export const RequireRoles = (
  ...roles: string[]
): ReturnType<typeof SetMetadata> => SetMetadata(REQUIRE_ROLES_KEY, roles);
