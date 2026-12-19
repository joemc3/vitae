import React from 'react';
import { LanguageSkill } from '../types/portfolio';
import { item, mark } from '../lib/mark';

interface LanguageItemProps {
  lang: LanguageSkill;
  className?: string;
  nameClassName?: string;
  proficiencyClassName?: string;
}

export function LanguageItem({ lang, className, nameClassName, proficiencyClassName }: LanguageItemProps) {
  const proficiency = mark(lang, 'proficiency');
  return (
    <span className={className} {...item(lang)}>
      <span className={nameClassName}>{mark(lang, 'language')}</span>
      {proficiency && <span className={proficiencyClassName}>{proficiency}</span>}
    </span>
  );
}
