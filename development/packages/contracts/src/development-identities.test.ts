import { describe, expect, it } from 'vitest';

import {
  DEVELOPMENT_IDENTITY_ROLE_KEYS,
  DEVELOPMENT_IDENTITY_SECTIONS,
  identityLabels,
  validateIdentitySelection,
  toggleIdentitySelection,
  FINANCE_WORK_PORT_ROLES,
  financeWorkPortRoleScope,
} from './development-identities.js';

describe('development identity catalog', () => {
  it('retains the freshman deputy secretary when adding or removing the league finance appointment', () => {
    const deputy = 'youth_league.freshman.deputy_secretary';
    const both = toggleIdentitySelection([deputy], 'youth_league.finance');
    expect(validateIdentitySelection(both)).toEqual({ ok: true });
    expect(toggleIdentitySelection(['youth_league.finance'], deputy)).toEqual([
      'youth_league.finance',
      deputy,
    ]);
    expect(identityLabels(both)).toEqual(['办公室·新生组副书记', '团委财务负责人']);
    expect(toggleIdentitySelection(both, 'youth_league.finance')).toEqual([deputy]);
  });
  it('contains every approved organization section in display order', () => {
    expect(DEVELOPMENT_IDENTITY_SECTIONS.map(({ id }) => id)).toEqual([
      'counselors',
      'student_union',
      'youth_league',
      'tms',
      'science_association',
      'media_center',
      'finance_ports',
    ]);
  });

  it('rejects two positions from one organization and accepts positions from separate organizations', () => {
    expect(validateIdentitySelection(['domain.arts_lead', 'department.arts_member'])).toMatchObject(
      { ok: false, groupId: 'student_union.arts_center' },
    );
    expect(
      validateIdentitySelection(['domain.arts_lead', 'department.sports_member']),
    ).toMatchObject({ ok: false, groupId: 'student_union' });
    expect(validateIdentitySelection(['domain.arts_lead', 'youth_league.practice.member'])).toEqual(
      {
        ok: true,
      },
    );
  });

  it('keeps platform administrator separate from the development lead role', () => {
    expect(DEVELOPMENT_IDENTITY_ROLE_KEYS).toContain('platform.admin');
    expect(DEVELOPMENT_IDENTITY_ROLE_KEYS).not.toContain('platform.super_admin');
  });

  it('returns visible labels in catalog order without exposing hidden legacy roles', () => {
    expect(
      identityLabels([
        'media_center.creative.member',
        'affiliation.tuanwei_member',
        'student_union.executive_president',
      ]),
    ).toEqual(['执行主席', '创意设计部部员']);
  });

  it('defines the complete approved hierarchy', () => {
    const section = (id: (typeof DEVELOPMENT_IDENTITY_SECTIONS)[number]['id']) =>
      DEVELOPMENT_IDENTITY_SECTIONS.find((candidate) => candidate.id === id);
    expect(section('counselors')?.groups.flatMap(({ options }) => options)).toHaveLength(5);
    expect(section('student_union')?.groups).toHaveLength(6);
    expect(section('youth_league')?.groups).toHaveLength(8);
    expect(section('tms')?.groups.flatMap(({ options }) => options)).toHaveLength(3);
    expect(section('science_association')?.groups).toHaveLength(7);
    expect(section('media_center')?.groups).toHaveLength(5);
    expect(section('finance_ports')?.groups).toHaveLength(3);
  });

  it('offers scoped work-port appointments without making finance positions conflict with ordinary roles', () => {
    expect(FINANCE_WORK_PORT_ROLES).toEqual([
      'media_center.director',
      'sports.finance',
      'bbs.finance',
      'bbs.lead',
    ]);
    expect(financeWorkPortRoleScope('sports.finance')).toEqual({
      type: 'organization',
      id: 'sports',
    });
    expect(financeWorkPortRoleScope('bbs.finance')).toEqual({ type: 'organization', id: 'bbs' });
    expect(financeWorkPortRoleScope('media_center.director')).toEqual({
      type: 'organization',
      id: 'media_center',
    });
    expect(financeWorkPortRoleScope('department.arts_member')).toBeNull();
    expect(
      validateIdentitySelection(['domain.arts_lead', 'sports.finance', 'bbs.lead', 'bbs.finance']),
    ).toEqual({ ok: true });
    expect(identityLabels(FINANCE_WORK_PORT_ROLES)).toEqual([
      '媒体中心主任',
      '体育经费负责人',
      'BBS负责人',
      'BBS经费负责人',
    ]);
    expect(
      validateIdentitySelection(['media_center.director', 'media_center.creative.minister']),
    ).toMatchObject({ ok: false, groupId: 'media_center' });
  });
  it('replaces hidden legacy positions and keeps finance appointments and other organizations', () => {
    expect(
      toggleIdentitySelection(
        [
          'affiliation.sast_member',
          'science_association.software.member',
          'youth_league.practice.member',
          'media_center.finance',
          'platform.admin',
        ],
        'science_association.chair',
      ),
    ).toEqual([
      'youth_league.practice.member',
      'media_center.finance',
      'platform.admin',
      'science_association.chair',
    ]);
    expect(toggleIdentitySelection(['domain.arts_lead'], 'student_union.finance')).toEqual([
      'domain.arts_lead',
      'student_union.finance',
    ]);
    expect(
      toggleIdentitySelection(
        ['domain.arts_lead', 'student_union.finance'],
        'student_union.finance',
      ),
    ).toEqual(['domain.arts_lead']);
  });
});
