from sentence_transformers import SentenceTransformer
import sys
import json

model = SentenceTransformer("all-MiniLM-L6-v2")


def cosine_similarity(a, b):
    dot_product = sum(x * y for x, y in zip(a, b))

    magnitude_a = sum(x * x for x in a) ** 0.5
    magnitude_b = sum(y * y for y in b) ** 0.5

    if magnitude_a == 0 or magnitude_b == 0:
        return 0

    return dot_product / (magnitude_a * magnitude_b)


def find_evidence(requirement, sentences, top_k=3):
    requirement_embedding = model.encode(requirement)

    results = []

    for sentence in sentences:
        sentence_embedding = model.encode(sentence)

        similarity = cosine_similarity(
            requirement_embedding,
            sentence_embedding
        )

        results.append({
            "sentence": sentence,
            "similarity": round(float(similarity), 4)
        })

    results.sort(
        key=lambda item: item["similarity"],
        reverse=True
    )

    return results[:top_k]


def main():
    input_data = json.loads(sys.stdin.read())

    requirement = input_data["requirement"]
    sentences = input_data["sentences"]

    results = find_evidence(
        requirement,
        sentences
    )

    print(json.dumps(results))


if __name__ == "__main__":
    main()