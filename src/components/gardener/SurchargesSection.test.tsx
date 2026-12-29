// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import SurchargesSection from './SurchargesSection';

const content = () => screen.getByText('casillas').closest('[hidden]');

describe('SurchargesSection', () => {
  afterEach(cleanup);

  it('plegado, con cuántos hay activos; se abre y se cierra', () => {
    render(<SurchargesSection values={[20, 0, 15, '']}><p>casillas</p></SurchargesSection>);
    const button = screen.getByRole('button', { name: /Recargos \(opcional\).*2 activos/ });
    expect(content()).toBeTruthy();
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(content()).toBeNull();
    fireEvent.click(button);
    expect(content()).toBeTruthy();
  });

  it('sin ninguno, lo dice', () => {
    render(<SurchargesSection values={[0, 0]}><p>casillas</p></SurchargesSection>);
    expect(screen.getByText('No cobras ninguno')).toBeTruthy();
  });

  it('si falta una casilla se abre solo y dice qué hacer; al rellenarla sigue abierto', () => {
    const { rerender } = render(<SurchargesSection values={['', 10]} missing={1}><p>casillas</p></SurchargesSection>);
    expect(content()).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Falta 1 casilla. Pon 0 en lo que no cobres.');
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<SurchargesSection values={[0, 10]} missing={0}><p>casillas</p></SurchargesSection>);
    expect(content()).toBeNull();
    expect(screen.getByRole('button', { name: /1 activo/ })).toBeTruthy();
  });
});
