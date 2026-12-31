// A table column with no colons in its divider row has no alignment, so
// `alignment` is null. Milkdown's default is 'left', and Yjs does not store a
// null attribute, so in shared editing such a column came back as 'left' and
// was saved as `:-` (T-292). Explicit `:--`, `:-:` and `--:` are kept.
export function withUnalignedCell(createSchema) {
  return (ctx) => {
    const spec = createSchema(ctx);
    return {
      ...spec,
      attrs: { ...spec.attrs, alignment: { default: null } },
      parseDOM: spec.parseDOM.map((rule) => ({
        ...rule,
        getAttrs: (dom) => {
          const attrs = rule.getAttrs(dom);
          return attrs && { ...attrs, alignment: dom.style.textAlign || null };
        },
      })),
      toDOM(node) {
        const out = spec.toDOM(node);
        // No style, so the column follows the page's text direction.
        if (!node.attrs.alignment) delete out[1].style;
        return out;
      },
    };
  };
}
