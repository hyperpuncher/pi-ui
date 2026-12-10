import {
	getModelSelectorSearchText,
	type ModelSearchItem,
} from "#pi/modes/interactive/model-search.js";

export function modelSearchText(model: ModelSearchItem): string {
	// Preserve camel-case boundaries that pi's case-insensitive matcher cannot see.
	const expandedName = model.name?.replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2");
	return `${expandedName ? `${expandedName} ` : ""}${model.id} ${getModelSelectorSearchText(model)}`;
}
